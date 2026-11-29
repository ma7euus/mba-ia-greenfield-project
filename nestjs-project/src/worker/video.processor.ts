import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job, PgBoss } from 'pg-boss';
import { In, Repository } from 'typeorm';
import {
  PG_BOSS,
  QUEUE_NAMES,
  VIDEO_PROCESS_QUEUE_OPTIONS,
} from '../queue/queue.constants';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { Video, type VideoMetadata } from '../videos/entities/video.entity';
import {
  PROCESSING_ERROR_CODES,
  VIDEO_PROCESSING_STATUS,
} from '../videos/videos.constants';
import { FfmpegRunner, type ProbeResult } from './ffmpeg.runner';
import {
  classifyProcessingError,
  MediaUnreadableError,
} from './processing-error.classifier';
import { THUMBNAIL_CONTENT_TYPE, WORKER_LIMITS } from './worker.constants';

export interface VideoProcessPayload {
  videoId: string;
}

export interface JobSettlement {
  id: string;
  status: 'completed' | 'failed' | 'deadletter';
  output?: object;
}

interface MediaSummary {
  durationSeconds: number;
  metadata: VideoMetadata;
}

/**
 * Consumer of `video.process` (phase-03-videos/TD-13, TD-14, TD-15).
 * At-least-once delivery is made harmless by conditional state writes: the
 * claim only accepts `queued`/`processing`, the result is only written while
 * `processing`, and the thumbnail key is deterministic.
 */
@Injectable()
export class VideoProcessor implements OnApplicationBootstrap {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    @Inject(PG_BOSS) private readonly boss: PgBoss,
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly ffmpeg: FfmpegRunner,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.boss.work<VideoProcessPayload>(
      QUEUE_NAMES.VIDEO_PROCESS,
      { batchSize: 1, perJobResults: true },
      async (jobs) => Promise.all(jobs.map((job) => this.handle(job))),
    );
    this.logger.log(`Consuming ${QUEUE_NAMES.VIDEO_PROCESS}`);
  }

  /** Processes one job and tells pg-boss how to settle it. Never throws. */
  async handle(
    job: Pick<Job<VideoProcessPayload>, 'id' | 'data' | 'retryCount'>,
  ): Promise<JobSettlement> {
    const { videoId } = job.data;
    const claimed = await this.claim(videoId);
    if (!claimed) {
      // Redelivery for a video already ready/failed (or deleted): ack without effects.
      return { id: job.id, status: 'completed', output: { skipped: true } };
    }

    try {
      await this.process(claimed);
      return { id: job.id, status: 'completed' };
    } catch (error) {
      return this.settleFailure(job, claimed, error);
    }
  }

  private async claim(videoId: string): Promise<Video | null> {
    const result = await this.videoRepository.update(
      {
        id: videoId,
        processing_status: In([
          VIDEO_PROCESSING_STATUS.QUEUED,
          VIDEO_PROCESSING_STATUS.PROCESSING,
        ]),
      },
      { processing_status: VIDEO_PROCESSING_STATUS.PROCESSING },
    );
    if (!result.affected) return null;
    return this.videoRepository.findOneBy({ id: videoId });
  }

  private async process(video: Video): Promise<void> {
    const storedSize = await this.storageService.headObject(video.original_key);
    if (storedSize === null) {
      // The original must exist before ffprobe's verdict is trusted; a missing
      // object is treated as transient (storage hiccup), not unreadable media.
      throw new Error(`Original object ${video.original_key} not found`);
    }
    const { url } = await this.storageService.presignGetObjectInternal(
      video.original_key,
    );

    const summary = this.summarize(await this.ffmpeg.probe(url));
    const atSeconds = Math.min(
      WORKER_LIMITS.THUMBNAIL_AT_SECONDS,
      summary.durationSeconds / 2,
    );
    const thumbnail = await this.ffmpeg.extractThumbnail(url, atSeconds);

    const thumbnailKey = STORAGE_KEYS.thumbnail(video.id);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );
    await this.videoRepository.update(
      { id: video.id, processing_status: VIDEO_PROCESSING_STATUS.PROCESSING },
      {
        processing_status: VIDEO_PROCESSING_STATUS.READY,
        duration_seconds: summary.durationSeconds,
        metadata: summary.metadata,
        thumbnail_key: thumbnailKey,
      },
    );
  }

  private summarize(probe: ProbeResult): MediaSummary {
    const video = probe.streams.find((stream) => stream.codec_type === 'video');
    if (!video) throw new MediaUnreadableError('no video stream');
    const durationSeconds = Number(probe.format.duration ?? video.duration);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new MediaUnreadableError(
        `invalid duration: ${probe.format.duration}`,
      );
    }
    return {
      durationSeconds,
      metadata: {
        formatName: probe.format.format_name ?? null,
        bitRate: probe.format.bit_rate ? Number(probe.format.bit_rate) : null,
        sizeBytes: probe.format.size ? Number(probe.format.size) : null,
        streams: probe.streams.map((stream) => ({
          codecType: stream.codec_type ?? null,
          codecName: stream.codec_name ?? null,
          width: stream.width ?? null,
          height: stream.height ?? null,
          durationSeconds: stream.duration ? Number(stream.duration) : null,
        })),
      },
    };
  }

  private async settleFailure(
    job: Pick<Job<VideoProcessPayload>, 'id' | 'retryCount'>,
    video: Video,
    error: unknown,
  ): Promise<JobSettlement> {
    const { code, retryable } = classifyProcessingError(error);
    const message = error instanceof Error ? error.message : String(error);
    const lastAttempt =
      job.retryCount >= VIDEO_PROCESS_QUEUE_OPTIONS.retryLimit;

    if (!retryable) {
      await this.markFailed(video, code, message);
      this.logger.warn(`Video ${video.id} unreadable: ${message}`);
      return { id: job.id, status: 'deadletter', output: { code, message } };
    }
    if (lastAttempt) {
      await this.markFailed(
        video,
        PROCESSING_ERROR_CODES.PROCESSING_FAILED,
        message,
      );
      this.logger.error(`Video ${video.id} failed after retries: ${message}`);
      return { id: job.id, status: 'failed', output: { code, message } };
    }
    this.logger.warn(
      `Video ${video.id} attempt ${job.retryCount + 1} failed, will retry: ${message}`,
    );
    return { id: job.id, status: 'failed', output: { code, message } };
  }

  private async markFailed(
    video: Video,
    code: (typeof PROCESSING_ERROR_CODES)[keyof typeof PROCESSING_ERROR_CODES],
    message: string,
  ): Promise<void> {
    await this.videoRepository.update(
      { id: video.id, processing_status: VIDEO_PROCESSING_STATUS.PROCESSING },
      {
        processing_status: VIDEO_PROCESSING_STATUS.FAILED,
        processing_error: { code, message },
      },
    );
  }
}

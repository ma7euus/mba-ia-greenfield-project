import { randomUUID } from 'crypto';
import { parse } from 'path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PgBoss } from 'pg-boss';
import {
  DataSource,
  EntityManager,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { PG_BOSS, QUEUE_NAMES } from '../queue/queue.constants';
import { fromTypeOrm } from '../queue/typeorm-boss.adapter';
import { isNoSuchUploadError } from '../storage/storage-errors';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import type { RequestPartUrlsDto } from './dto/request-part-urls.dto';
import type { StartUploadDto } from './dto/start-upload.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { assertPartsComplete } from './upload-parts.validator';
import {
  UPLOAD_LIMITS,
  VIDEO_PROCESSING_STATUS,
  VIDEO_STATUS,
} from './videos.constants';
import {
  InvalidPartNumberException,
  UploadIncompleteException,
  UploadSessionExpiredException,
  VideoNotAvailableException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoNotUploadingException,
} from './videos.exceptions';
import type {
  CompleteUploadResponse,
  PartUrlsResponse,
  RedirectTarget,
  StartUploadResponse,
  UploadedPartsResponse,
  VideoDetailsResponse,
} from './videos.types';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_CONSTRAINT = 'UQ_videos_public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 5;

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return (
    driverError?.code === PG_UNIQUE_VIOLATION &&
    driverError?.constraint === PUBLIC_ID_CONSTRAINT
  );
}

/** States in which the original object is complete in storage (phase-03-videos/TD-08). */
const ORIGINAL_AVAILABLE_STATUSES: ReadonlySet<string> = new Set([
  VIDEO_PROCESSING_STATUS.QUEUED,
  VIDEO_PROCESSING_STATUS.PROCESSING,
  VIDEO_PROCESSING_STATUS.READY,
  VIDEO_PROCESSING_STATUS.FAILED,
]);

/**
 * `Content-Disposition` for downloads (phase-03-videos/TD-08, TD-10): an ASCII
 * `filename` fallback with quotes/control chars replaced, plus the RFC 5987
 * `filename*` carrying the original UTF-8 name.
 */
export function attachmentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** `aula.final.mp4` → `aula.final`; a name made only of an extension is kept as is. */
export function titleFromFileName(fileName: string): string {
  const { name } = parse(fileName);
  return name.length > 0 ? name : fileName;
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly dataSource: DataSource,
    @Inject(PG_BOSS) private readonly boss: PgBoss,
  ) {}

  /**
   * Creates the draft and its multipart session before the first byte
   * (phase-03-videos/TD-04, TD-05, TD-06). The multipart is created first; if
   * the row cannot be inserted, the multipart is aborted on a best-effort basis.
   */
  async startUpload(
    userId: string,
    dto: StartUploadDto,
  ): Promise<StartUploadResponse> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new Error(`User ${userId} has no channel`);
    }

    const id = randomUUID();
    const originalKey = STORAGE_KEYS.original(id);
    const partSize = UPLOAD_LIMITS.PART_SIZE_BYTES;
    const partCount = Math.ceil(dto.sizeBytes / partSize);
    const uploadExpiresAt = new Date(
      Date.now() + UPLOAD_LIMITS.SESSION_TTL_HOURS * 3600 * 1000,
    );

    const uploadId = await this.storageService.createMultipartUpload(
      originalKey,
      dto.contentType,
    );

    let video: Video;
    try {
      video = await this.insertWithUniquePublicId({
        id,
        channel_id: channel.id,
        title: titleFromFileName(dto.fileName),
        status: VIDEO_STATUS.DRAFT,
        processing_status: VIDEO_PROCESSING_STATUS.UPLOADING,
        original_file_name: dto.fileName,
        content_type: dto.contentType,
        size_bytes: dto.sizeBytes,
        part_size: partSize,
        part_count: partCount,
        upload_id: uploadId,
        upload_expires_at: uploadExpiresAt,
        original_key: originalKey,
      });
    } catch (error) {
      await this.abortQuietly(originalKey, uploadId);
      throw error;
    }

    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      processingStatus: video.processing_status,
      sizeBytes: video.size_bytes,
      partSize: video.part_size,
      partCount: video.part_count,
      uploadExpiresAt: video.upload_expires_at.toISOString(),
    };
  }

  /** Presigned UploadPart URLs (1 h) for the requested parts (phase-03-videos/TD-04, TD-05). */
  async requestPartUrls(
    userId: string,
    publicId: string,
    dto: RequestPartUrlsDto,
  ): Promise<PartUrlsResponse> {
    const video = await this.findOwnedVideo(userId, publicId);
    this.assertUploadSessionOpen(video);
    for (const partNumber of dto.partNumbers) {
      if (partNumber > video.part_count) {
        throw new InvalidPartNumberException(partNumber, video.part_count);
      }
    }

    const parts = await Promise.all(
      dto.partNumbers.map(async (partNumber) => {
        const { url, expiresAt } = await this.storageService.presignUploadPart(
          video.original_key,
          video.upload_id!,
          partNumber,
        );
        return { partNumber, url, expiresAt: expiresAt.toISOString() };
      }),
    );
    return { parts };
  }

  /** Parts the storage already confirmed — the resume point (phase-03-videos/TD-04). */
  async listUploadedParts(
    userId: string,
    publicId: string,
  ): Promise<UploadedPartsResponse> {
    const video = await this.findOwnedVideo(userId, publicId);
    this.assertUploadSessionOpen(video);
    const parts = await this.storageService.listParts(
      video.original_key,
      video.upload_id!,
    );
    return {
      partSize: video.part_size,
      partCount: video.part_count,
      uploadExpiresAt: video.upload_expires_at.toISOString(),
      parts,
    };
  }

  /**
   * Closes the multipart, checks the real size and publishes `video.process`
   * in the same transaction that writes `queued` (phase-03-videos/TD-13,
   * TD-12, TD-05). The row is locked `FOR UPDATE`, so concurrent completions
   * and the sweeper serialize on it. Idempotent by state: a repeated call
   * returns the current state and publishes nothing.
   */
  async completeUpload(
    userId: string,
    publicId: string,
  ): Promise<CompleteUploadResponse> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new VideoNotFoundException();

    return this.dataSource.transaction(async (manager) => {
      const video = await manager.findOne(Video, {
        where: { public_id: publicId, channel_id: channel.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!video) throw new VideoNotFoundException();

      if (video.processing_status !== VIDEO_PROCESSING_STATUS.UPLOADING) {
        if (
          video.processing_status === VIDEO_PROCESSING_STATUS.UPLOAD_EXPIRED
        ) {
          throw new UploadSessionExpiredException();
        }
        return {
          publicId: video.public_id,
          processingStatus: video.processing_status,
        };
      }
      this.assertUploadSessionOpen(video);

      await this.closeMultipart(video);
      const storedSize = await this.storageService.headObject(
        video.original_key,
      );
      if (storedSize !== video.size_bytes) {
        throw new UploadIncompleteException(
          `stored object has ${storedSize ?? 0} bytes, declared ${video.size_bytes}`,
        );
      }

      await this.enqueueProcessing(manager, video);
      return {
        publicId: video.public_id,
        processingStatus: VIDEO_PROCESSING_STATUS.QUEUED,
      };
    });
  }

  /**
   * Validates the confirmed parts and completes the multipart. A missing
   * multipart (`NoSuchUpload`) means the storage already completed it — e.g.
   * the API crashed after CompleteMultipartUpload and the client retried — so
   * the caller falls through to the HeadObject size check.
   */
  private async closeMultipart(video: Video): Promise<void> {
    try {
      const parts = await this.storageService.listParts(
        video.original_key,
        video.upload_id!,
      );
      assertPartsComplete(parts, {
        partCount: video.part_count,
        partSize: video.part_size,
        sizeBytes: video.size_bytes,
      });
      await this.storageService.completeMultipartUpload(
        video.original_key,
        video.upload_id!,
        parts,
      );
    } catch (error) {
      if (!isNoSuchUploadError(error)) throw error;
    }
  }

  private async enqueueProcessing(
    manager: EntityManager,
    video: Video,
  ): Promise<void> {
    await manager.update(
      Video,
      { id: video.id },
      { processing_status: VIDEO_PROCESSING_STATUS.QUEUED, upload_id: null },
    );
    await this.boss.send(
      QUEUE_NAMES.VIDEO_PROCESS,
      { videoId: video.id },
      { db: fromTypeOrm(manager.queryRunner!), singletonKey: video.id },
    );
  }

  /** Owner view of the video and its processing result (phase-03-videos/TD-06, TD-09). */
  async getOwnedVideo(
    userId: string,
    publicId: string,
  ): Promise<VideoDetailsResponse> {
    const video = await this.findOwnedVideo(userId, publicId);
    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      processingStatus: video.processing_status,
      sizeBytes: video.size_bytes,
      contentType: video.content_type,
      durationSeconds: video.duration_seconds,
      metadata: video.metadata,
      hasThumbnail: video.thumbnail_key !== null,
      processingError: video.processing_error,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }

  /** Presigned GET of the original; the storage serves `Range` (phase-03-videos/TD-08). */
  async getPlaybackUrl(
    userId: string,
    publicId: string,
  ): Promise<RedirectTarget> {
    const video = await this.findOwnedVideo(userId, publicId);
    this.assertOriginalAvailable(video);
    const { url } = await this.storageService.presignGetObject(
      video.original_key,
    );
    return { url, statusCode: 302 };
  }

  /** Same as playback, with `Content-Disposition: attachment` (phase-03-videos/TD-08, TD-10). */
  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<RedirectTarget> {
    const video = await this.findOwnedVideo(userId, publicId);
    this.assertOriginalAvailable(video);
    const { url } = await this.storageService.presignGetObject(
      video.original_key,
      { contentDisposition: attachmentDisposition(video.original_file_name) },
    );
    return { url, statusCode: 302 };
  }

  /** Presigned GET of the thumbnail, only once `ready` (phase-03-videos/TD-02, TD-08). */
  async getThumbnailUrl(
    userId: string,
    publicId: string,
  ): Promise<RedirectTarget> {
    const video = await this.findOwnedVideo(userId, publicId);
    if (
      video.processing_status !== VIDEO_PROCESSING_STATUS.READY ||
      !video.thumbnail_key
    ) {
      throw new VideoNotReadyException();
    }
    const { url } = await this.storageService.presignGetObject(
      video.thumbnail_key,
    );
    return { url, statusCode: 302 };
  }

  private assertOriginalAvailable(video: Video): void {
    if (!ORIGINAL_AVAILABLE_STATUSES.has(video.processing_status)) {
      throw new VideoNotAvailableException();
    }
  }

  /**
   * Loads the video scoped to the caller's channel, before any storage call.
   * Another channel's video and an unknown `publicId` are indistinguishable
   * (`404`), so a draft's existence is never confirmed (phase-03-videos/TD-09).
   */
  private async findOwnedVideo(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new VideoNotFoundException();
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel_id: channel.id },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  private assertUploadSessionOpen(video: Video): void {
    if (
      video.processing_status === VIDEO_PROCESSING_STATUS.UPLOAD_EXPIRED ||
      (video.processing_status === VIDEO_PROCESSING_STATUS.UPLOADING &&
        video.upload_expires_at.getTime() <= Date.now())
    ) {
      throw new UploadSessionExpiredException();
    }
    if (
      video.processing_status !== VIDEO_PROCESSING_STATUS.UPLOADING ||
      !video.upload_id
    ) {
      throw new VideoNotUploadingException();
    }
  }

  private async insertWithUniquePublicId(
    row: Omit<
      Video,
      | 'public_id'
      | 'channel'
      | 'thumbnail_key'
      | 'duration_seconds'
      | 'metadata'
      | 'processing_error'
      | 'created_at'
      | 'updated_at'
    >,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...row,
            public_id: generatePublicId(),
          }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= MAX_PUBLIC_ID_ATTEMPTS) {
          throw error;
        }
      }
    }
  }

  /** Best-effort cleanup: the original error is what the caller must see. */
  private async abortQuietly(key: string, uploadId: string): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (abortError) {
      this.logger.warn(
        `Could not abort multipart ${uploadId} for ${key}: ${String(abortError)}`,
      );
    }
  }
}

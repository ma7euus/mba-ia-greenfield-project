import { randomUUID } from 'crypto';
import { parse } from 'path';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import type { StartUploadDto } from './dto/start-upload.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  UPLOAD_LIMITS,
  VIDEO_PROCESSING_STATUS,
  VIDEO_STATUS,
} from './videos.constants';
import type { StartUploadResponse } from './videos.types';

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

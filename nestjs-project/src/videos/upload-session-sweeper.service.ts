import { Injectable, Logger } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { isNoSuchUploadError } from '../storage/storage-errors';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { UPLOAD_SWEEPER, VIDEO_PROCESSING_STATUS } from './videos.constants';

interface ExpiredRow {
  id: string;
  original_key: string;
  upload_id: string | null;
}

/**
 * Keeps the database and the storage consistent for abandoned uploads
 * (phase-03-videos/TD-05, TD-11). Called by UploadSessionSweeperTrigger on a
 * schedule and directly by tests. Every run is idempotent: rows are re-checked
 * under `FOR UPDATE SKIP LOCKED`, so concurrent runs never sweep the same row.
 */
@Injectable()
export class UploadSessionSweeperService {
  private readonly logger = new Logger(UploadSessionSweeperService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly storageService: StorageService,
  ) {}

  /** `uploading` sessions past `upload_expires_at` → multipart aborted + `upload_expired`. */
  async sweepExpired(): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<ExpiredRow[]>(
        `SELECT id, original_key, upload_id FROM videos
          WHERE processing_status = $1 AND upload_expires_at < now()
          ORDER BY upload_expires_at
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [VIDEO_PROCESSING_STATUS.UPLOADING, UPLOAD_SWEEPER.BATCH_SIZE],
      );
      for (const row of rows) {
        if (row.upload_id) {
          await this.abortIfPresent(row.original_key, row.upload_id);
        }
        await manager.update(
          Video,
          { id: row.id },
          {
            processing_status: VIDEO_PROCESSING_STATUS.UPLOAD_EXPIRED,
            upload_id: null,
          },
        );
      }
      if (rows.length > 0) {
        this.logger.log(`Expired ${rows.length} upload session(s)`);
      }
      return rows.length;
    });
  }

  /**
   * Multipart uploads under `videos/` with no `uploading` row → aborted.
   * `referenceTime` defaults to now; it is a parameter (not a stubbed clock) so
   * tests can move past the grace period without skewing the S3 request signer.
   */
  async sweepOrphans(referenceTime: number = Date.now()): Promise<number> {
    const uploads = await this.storageService.listMultipartUploads(
      STORAGE_KEYS.root,
    );
    const cutoff = referenceTime - UPLOAD_SWEEPER.ORPHAN_GRACE_MS;
    const candidates = uploads.filter(
      (upload) => upload.initiated && upload.initiated.getTime() < cutoff,
    );
    if (candidates.length === 0) return 0;

    const live = await this.dataSource.getRepository(Video).find({
      select: { upload_id: true },
      where: {
        processing_status: VIDEO_PROCESSING_STATUS.UPLOADING,
        upload_id: In(candidates.map((upload) => upload.uploadId)),
      },
    });
    const liveIds = new Set(live.map((video) => video.upload_id));
    const orphans = candidates.filter(
      (upload) => !liveIds.has(upload.uploadId),
    );
    for (const orphan of orphans) {
      await this.abortIfPresent(orphan.key, orphan.uploadId);
    }
    if (orphans.length > 0) {
      this.logger.log(`Aborted ${orphans.length} orphan multipart upload(s)`);
    }
    return orphans.length;
  }

  /** A multipart already gone (aborted or completed elsewhere) is not an error. */
  private async abortIfPresent(key: string, uploadId: string): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (error) {
      if (!isNoSuchUploadError(error)) throw error;
    }
  }
}

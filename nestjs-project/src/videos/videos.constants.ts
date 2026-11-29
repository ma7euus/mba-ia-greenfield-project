/** Publication state — only `draft` exists in Phase 03; Phase 04 extends it (phase-03-videos/TD-06). */
export const VIDEO_STATUS = {
  DRAFT: 'draft',
} as const;
export type VideoStatus = (typeof VIDEO_STATUS)[keyof typeof VIDEO_STATUS];

/** Byte path + job lifecycle (phase-03-videos/TD-06, TD-05). */
export const VIDEO_PROCESSING_STATUS = {
  UPLOADING: 'uploading',
  QUEUED: 'queued',
  PROCESSING: 'processing',
  READY: 'ready',
  FAILED: 'failed',
  UPLOAD_EXPIRED: 'upload_expired',
} as const;
export type VideoProcessingStatus =
  (typeof VIDEO_PROCESSING_STATUS)[keyof typeof VIDEO_PROCESSING_STATUS];

/** Processing failure codes stored in `videos.processing_error.code` (phase-03-videos/TD-15). */
export const PROCESSING_ERROR_CODES = {
  MEDIA_UNREADABLE: 'MEDIA_UNREADABLE',
  PROCESSING_FAILED: 'PROCESSING_FAILED',
} as const;
export type ProcessingErrorCode =
  (typeof PROCESSING_ERROR_CODES)[keyof typeof PROCESSING_ERROR_CODES];

/** Upload limits (phase-03-videos/TD-05). */
export const UPLOAD_LIMITS = {
  MAX_SIZE_BYTES: 10_737_418_240, // 10 GiB
  PART_SIZE_BYTES: 67_108_864, // 64 MiB
  SESSION_TTL_HOURS: 24,
} as const;

/** Length of the public URL identifier (phase-03-videos/TD-07). */
export const PUBLIC_ID_LENGTH = 11;

/** Upload-session sweeper cadence and safety margins (phase-03-videos/TD-05, TD-11). */
export const UPLOAD_SWEEPER = {
  INTERVAL_MS: 10 * 60 * 1000,
  BATCH_SIZE: 100,
  /**
   * POST /videos creates the multipart before inserting the row, so a multipart
   * without a row is only treated as orphan once it is older than this.
   */
  ORPHAN_GRACE_MS: 60 * 60 * 1000,
} as const;

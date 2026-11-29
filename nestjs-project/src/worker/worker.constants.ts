/** Child-process limits of the worker (phase-03-videos/TD-14). */
export const WORKER_LIMITS = {
  PROBE_TIMEOUT_MS: 60_000,
  THUMBNAIL_TIMEOUT_MS: 120_000,
  /** Thumbnail frame: 1 s in, or the middle of clips shorter than 2 s. */
  THUMBNAIL_AT_SECONDS: 1,
} as const;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

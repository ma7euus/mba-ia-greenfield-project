import {
  PROCESSING_ERROR_CODES,
  type ProcessingErrorCode,
} from '../videos/videos.constants';
import { FfmpegExitError } from './ffmpeg.runner';

/** Deterministic problem with the media itself — retrying cannot help. */
export class MediaUnreadableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'MediaUnreadableError';
  }
}

export interface ErrorClassification {
  code: ProcessingErrorCode;
  /** `false` = terminal on the first attempt; `true` = retry with backoff. */
  retryable: boolean;
}

/**
 * Policy of phase-03-videos/TD-15. Terminal (`MEDIA_UNREADABLE`, no retry):
 * ffprobe/ffmpeg exiting non-zero on an object known to exist, no video
 * stream, duration ≤ 0 — all raised as MediaUnreadableError or FfmpegExitError
 * by the processor after it confirmed the object exists. Everything else
 * (storage/DB errors, killed or timed-out processes, job expiry) is transient
 * and ends as `PROCESSING_FAILED` only after the retries are exhausted.
 */
export function classifyProcessingError(error: unknown): ErrorClassification {
  if (
    error instanceof MediaUnreadableError ||
    error instanceof FfmpegExitError
  ) {
    return { code: PROCESSING_ERROR_CODES.MEDIA_UNREADABLE, retryable: false };
  }
  return { code: PROCESSING_ERROR_CODES.PROCESSING_FAILED, retryable: true };
}

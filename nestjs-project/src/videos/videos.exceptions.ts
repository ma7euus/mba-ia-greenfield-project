import { DomainException } from '../common/exceptions/domain.exception';

/** `publicId` unknown or owned by another channel (phase-03-videos/TD-09). */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

/** Upload-session operation while `processing_status` ≠ `uploading` (phase-03-videos/TD-04). */
export class VideoNotUploadingException extends DomainException {
  constructor() {
    super('VIDEO_NOT_UPLOADING', 409, 'Video is not accepting upload parts');
  }
}

/** Session past `upload_expires_at` or already `upload_expired` (phase-03-videos/TD-05). */
export class UploadSessionExpiredException extends DomainException {
  constructor() {
    super('UPLOAD_SESSION_EXPIRED', 409, 'Upload session has expired');
  }
}

/** `partNumber` outside 1..`part_count` (phase-03-videos/TD-05). */
export class InvalidPartNumberException extends DomainException {
  constructor(partNumber: number, partCount: number) {
    super(
      'INVALID_PART_NUMBER',
      422,
      `Part number ${partNumber} is outside 1..${partCount}`,
    );
  }
}

/**
 * Parts received do not add up to the declared upload: a part is missing, a
 * non-final part differs from `part_size`, the total differs from `size_bytes`
 * or exceeds 10 GiB (phase-03-videos/TD-05).
 */
export class UploadIncompleteException extends DomainException {
  constructor(reason: string) {
    super('UPLOAD_INCOMPLETE', 422, `Upload is incomplete: ${reason}`);
  }
}

/** Stream/download before the original is complete (`uploading` or `upload_expired`) (phase-03-videos/TD-08). */
export class VideoNotAvailableException extends DomainException {
  constructor() {
    super('VIDEO_NOT_AVAILABLE', 409, 'Video original is not available yet');
  }
}

/** Thumbnail requested while `processing_status` ≠ `ready` (phase-03-videos/TD-06, TD-08). */
export class VideoNotReadyException extends DomainException {
  constructor() {
    super('VIDEO_NOT_READY', 409, 'Video is not ready');
  }
}

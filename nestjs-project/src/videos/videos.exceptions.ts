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

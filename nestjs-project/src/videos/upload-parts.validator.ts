import type { UploadedPart } from '../storage/storage.service';
import { UPLOAD_LIMITS } from './videos.constants';
import { UploadIncompleteException } from './videos.exceptions';

export interface UploadLayout {
  partCount: number;
  partSize: number;
  sizeBytes: number;
}

/**
 * Checks the parts confirmed by the storage against the session layout before
 * CompleteMultipartUpload (phase-03-videos/TD-05). Presigned UploadPart URLs do
 * not cap the bytes a client sends, so this is where the real size is enforced.
 */
export function assertPartsComplete(
  parts: UploadedPart[],
  layout: UploadLayout,
): void {
  const byNumber = new Map(parts.map((part) => [part.partNumber, part]));
  for (let number = 1; number <= layout.partCount; number++) {
    if (!byNumber.has(number)) {
      throw new UploadIncompleteException(`part ${number} is missing`);
    }
  }
  if (parts.length !== layout.partCount) {
    throw new UploadIncompleteException(
      `expected ${layout.partCount} parts, storage has ${parts.length}`,
    );
  }
  for (let number = 1; number < layout.partCount; number++) {
    const size = byNumber.get(number)!.size;
    if (size !== layout.partSize) {
      throw new UploadIncompleteException(
        `part ${number} has ${size} bytes, expected ${layout.partSize}`,
      );
    }
  }
  const total = parts.reduce((sum, part) => sum + part.size, 0);
  if (total !== layout.sizeBytes) {
    throw new UploadIncompleteException(
      `received ${total} bytes, declared ${layout.sizeBytes}`,
    );
  }
  if (total > UPLOAD_LIMITS.MAX_SIZE_BYTES) {
    throw new UploadIncompleteException(
      `received ${total} bytes, limit is ${UPLOAD_LIMITS.MAX_SIZE_BYTES}`,
    );
  }
}

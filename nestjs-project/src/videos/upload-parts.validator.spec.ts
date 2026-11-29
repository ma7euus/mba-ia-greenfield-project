import type { UploadedPart } from '../storage/storage.service';
import { assertPartsComplete } from './upload-parts.validator';
import { UPLOAD_LIMITS } from './videos.constants';
import { UploadIncompleteException } from './videos.exceptions';

const PART = UPLOAD_LIMITS.PART_SIZE_BYTES;
const part = (partNumber: number, size: number): UploadedPart => ({
  partNumber,
  size,
  etag: `"etag-${partNumber}"`,
});

describe('assertPartsComplete', () => {
  const layout = { partCount: 3, partSize: PART, sizeBytes: 2 * PART + 10 };

  it('should accept every part present, non-final parts at partSize and the declared total', () => {
    expect(() =>
      assertPartsComplete([part(1, PART), part(2, PART), part(3, 10)], layout),
    ).not.toThrow();
  });

  it('should reject a missing part', () => {
    expect(() =>
      assertPartsComplete([part(1, PART), part(3, 10)], layout),
    ).toThrow(UploadIncompleteException);
  });

  it('should reject a non-final part smaller than partSize', () => {
    expect(() =>
      assertPartsComplete(
        [part(1, PART), part(2, PART - 1), part(3, 11)],
        layout,
      ),
    ).toThrow(/part 2 has/);
  });

  it('should reject a total that differs from the declared size', () => {
    expect(() =>
      assertPartsComplete([part(1, PART), part(2, PART), part(3, 20)], layout),
    ).toThrow(/received .* declared/);
  });

  it('should reject a total above the 10 GiB limit even when it matches the declaration', () => {
    const oversized = {
      partCount: 161,
      partSize: PART,
      sizeBytes: 160 * PART + 1,
    };
    const parts = [
      ...Array.from({ length: 160 }, (_, i) => part(i + 1, PART)),
      part(161, 1),
    ];

    expect(() => assertPartsComplete(parts, oversized)).toThrow(/limit/);
  });

  it('should carry the UPLOAD_INCOMPLETE error code', () => {
    expect(() => assertPartsComplete([], layout)).toThrow(
      expect.objectContaining({
        errorCode: 'UPLOAD_INCOMPLETE',
        httpStatus: 422,
      }) as Error,
    );
  });
});

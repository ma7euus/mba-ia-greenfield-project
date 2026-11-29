export const S3_INTERNAL_CLIENT = Symbol('S3_INTERNAL_CLIENT');
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');

/** Validity of presigned UploadPart URLs (phase-03-videos/TD-05). */
export const UPLOAD_PART_URL_TTL_SECONDS = 60 * 60;
/** Validity of presigned GET URLs for stream / download / thumbnail (phase-03-videos/TD-08). */
export const READ_URL_TTL_SECONDS = 15 * 60;

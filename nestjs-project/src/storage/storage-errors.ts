/** The multipart upload no longer exists (already completed or aborted). */
export const isNoSuchUploadError = (error: unknown): boolean =>
  (error as { name?: string })?.name === 'NoSuchUpload';

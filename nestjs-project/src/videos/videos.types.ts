import type { VideoProcessingStatus, VideoStatus } from './videos.constants';

/** Response of POST /videos (### API Contracts → POST /videos). */
export interface StartUploadResponse {
  id: string;
  publicId: string;
  title: string;
  status: VideoStatus;
  processingStatus: VideoProcessingStatus;
  sizeBytes: number;
  partSize: number;
  partCount: number;
  uploadExpiresAt: string;
}

/** Response of POST /videos/:publicId/upload/parts. */
export interface PartUrlsResponse {
  parts: { partNumber: number; url: string; expiresAt: string }[];
}

/** Response of GET /videos/:publicId/upload/parts. */
export interface UploadedPartsResponse {
  partSize: number;
  partCount: number;
  uploadExpiresAt: string;
  parts: { partNumber: number; size: number; etag: string }[];
}

/** Response of POST /videos/:publicId/upload/complete. */
export interface CompleteUploadResponse {
  publicId: string;
  processingStatus: VideoProcessingStatus;
}

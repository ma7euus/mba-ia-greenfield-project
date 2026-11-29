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

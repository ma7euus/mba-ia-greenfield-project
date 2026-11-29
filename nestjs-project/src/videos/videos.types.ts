import type { VideoProcessingStatus, VideoStatus } from './videos.constants';
import type {
  VideoMetadata,
  VideoProcessingError,
} from './entities/video.entity';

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

/** Response of GET /videos/:publicId (phase-03-videos/TD-06, TD-09). */
export interface VideoDetailsResponse {
  id: string;
  publicId: string;
  title: string;
  status: VideoStatus;
  processingStatus: VideoProcessingStatus;
  sizeBytes: number;
  contentType: string;
  durationSeconds: number | null;
  metadata: VideoMetadata | null;
  hasThumbnail: boolean;
  processingError: VideoProcessingError | null;
  createdAt: string;
  updatedAt: string;
}

/** Target of the 302 issued by the stream/download/thumbnail routes (phase-03-videos/TD-08). */
export interface RedirectTarget {
  url: string;
  statusCode: 302;
}

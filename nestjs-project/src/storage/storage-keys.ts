/**
 * Single source of truth for object keys (phase-03-videos/TD-02).
 * Every object of a video lives under `videos/{videoId}/`.
 */
export const STORAGE_KEYS = {
  root: 'videos/',
  original: (videoId: string): string => `videos/${videoId}/original`,
  thumbnail: (videoId: string): string => `videos/${videoId}/thumbnail.jpg`,
  videoPrefix: (videoId: string): string => `videos/${videoId}/`,
} as const;

import { STORAGE_KEYS } from './storage-keys';

describe('STORAGE_KEYS', () => {
  const videoId = '6f1c2a8e-3b7d-4e1f-9a2b-0c4d5e6f7a8b';

  it('should place the original under videos/{id}/original', () => {
    expect(STORAGE_KEYS.original(videoId)).toBe(`videos/${videoId}/original`);
  });

  it('should place the thumbnail under videos/{id}/thumbnail.jpg', () => {
    expect(STORAGE_KEYS.thumbnail(videoId)).toBe(
      `videos/${videoId}/thumbnail.jpg`,
    );
  });

  it('should keep every object of a video under the same prefix', () => {
    const prefix = STORAGE_KEYS.videoPrefix(videoId);
    expect(STORAGE_KEYS.original(videoId).startsWith(prefix)).toBe(true);
    expect(STORAGE_KEYS.thumbnail(videoId).startsWith(prefix)).toBe(true);
  });
});

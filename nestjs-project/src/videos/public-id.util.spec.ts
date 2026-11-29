import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should produce 11 base64url characters', () => {
    for (let i = 0; i < 200; i++) {
      expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should not repeat across a large sample', () => {
    const sample = new Set(Array.from({ length: 5000 }, generatePublicId));
    expect(sample.size).toBe(5000);
  });
});

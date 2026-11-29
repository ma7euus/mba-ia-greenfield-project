import { randomBytes } from 'crypto';
import { PUBLIC_ID_LENGTH } from './videos.constants';

/**
 * Short public URL identifier: 8 random bytes encoded as base64url yield
 * exactly 11 characters (phase-03-videos/TD-07). Uniqueness is guaranteed by
 * the `UQ_videos_public_id` constraint, not by the generator.
 */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url').slice(0, PUBLIC_ID_LENGTH);
}

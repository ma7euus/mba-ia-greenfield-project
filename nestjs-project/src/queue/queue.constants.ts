export const PG_BOSS = Symbol('PG_BOSS');

export const QUEUE_NAMES = {
  VIDEO_PROCESS: 'video.process',
} as const;

/**
 * `video.process` queue options (phase-03-videos/TD-12, TD-15).
 * `stately` lets `singletonKey: videoId` keep at most one job per video in each
 * state, so a repeated upload completion cannot queue a second job; retries are
 * exponential and capped at 3.
 */
export const VIDEO_PROCESS_QUEUE_OPTIONS = {
  policy: 'stately',
  retryLimit: 3,
  retryBackoff: true,
} as const;

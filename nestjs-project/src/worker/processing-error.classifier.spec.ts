import {
  FfmpegExitError,
  FfmpegKilledError,
  FfmpegTimeoutError,
} from './ffmpeg.runner';
import {
  classifyProcessingError,
  MediaUnreadableError,
} from './processing-error.classifier';

describe('classifyProcessingError', () => {
  it.each([
    ['no video stream', new MediaUnreadableError('no video stream')],
    ['non-positive duration', new MediaUnreadableError('invalid duration: 0')],
    [
      'ffprobe exiting non-zero on an existing object',
      new FfmpegExitError('ffprobe', 1, 'Invalid data found'),
    ],
    [
      'thumbnail failure after a valid probe',
      new FfmpegExitError('ffmpeg', 1, 'Output file is empty'),
    ],
  ])('should treat %s as terminal MEDIA_UNREADABLE', (_label, error) => {
    expect(classifyProcessingError(error)).toEqual({
      code: 'MEDIA_UNREADABLE',
      retryable: false,
    });
  });

  it.each([
    ['a timed-out process', new FfmpegTimeoutError('ffmpeg', 120000)],
    [
      'a process killed by a signal',
      new FfmpegKilledError('ffmpeg', 'SIGKILL'),
    ],
    ['a storage error', new Error('connect ECONNREFUSED minio:9000')],
    ['a database error', new Error('Connection terminated unexpectedly')],
    ['a non-Error value', 'boom'],
  ])('should treat %s as transient PROCESSING_FAILED', (_label, error) => {
    expect(classifyProcessingError(error)).toEqual({
      code: 'PROCESSING_FAILED',
      retryable: true,
    });
  });
});

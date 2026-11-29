import { readdir } from 'fs/promises';
import { createServer, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  FfmpegExitError,
  FfmpegRunner,
  FfmpegTimeoutError,
} from './ffmpeg.runner';

const SAMPLE = join(__dirname, '__fixtures__', 'sample.mp4'); // 2 s, 320x240 h264 + aac
const CORRUPT = join(__dirname, '__fixtures__', 'corrupt.mp4'); // random bytes

const thumbnailTempFiles = async (): Promise<string[]> =>
  (await readdir(tmpdir())).filter((name) => name.startsWith('thumbnail-'));

/** Real ffprobe/ffmpeg binaries (FFmpeg 5.1 from Debian 12, phase-03-videos/TD-14). */
describe('FfmpegRunner (integration)', () => {
  const runner = new FfmpegRunner();

  describe('probe', () => {
    it('should return format.duration and streams[].codec_type for a valid video', async () => {
      const result = await runner.probe(SAMPLE);

      expect(Number(result.format.duration)).toBeCloseTo(2, 1);
      expect(result.streams.map((stream) => stream.codec_type)).toEqual(
        expect.arrayContaining(['video', 'audio']),
      );
      expect(
        result.streams.find((stream) => stream.codec_type === 'video'),
      ).toMatchObject({ codec_name: 'h264', width: 320, height: 240 });
    });

    it('should reject a corrupt file with FfmpegExitError', async () => {
      await expect(runner.probe(CORRUPT)).rejects.toBeInstanceOf(
        FfmpegExitError,
      );
    });
  });

  describe('extractThumbnail', () => {
    it('should produce a JPEG frame and leave no temp file behind', async () => {
      const before = await thumbnailTempFiles();

      const jpeg = await runner.extractThumbnail(SAMPLE, 1);

      expect(jpeg.length).toBeGreaterThan(0);
      expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(await thumbnailTempFiles()).toEqual(before);
    });

    it('should reject a corrupt file and leave no temp file behind', async () => {
      const before = await thumbnailTempFiles();

      await expect(runner.extractThumbnail(CORRUPT, 1)).rejects.toBeInstanceOf(
        FfmpegExitError,
      );
      expect(await thumbnailTempFiles()).toEqual(before);
    });
  });

  describe('timeout', () => {
    let server: Server;
    let url: string;
    const sockets = new Set<Socket>();

    beforeAll(async () => {
      // Accepts the connection and never answers, so ffmpeg blocks on input.
      server = createServer((socket) => sockets.add(socket));
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const address = server.address() as { port: number };
      url = `http://127.0.0.1:${address.port}/hang.mp4`;
    });

    afterAll(async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('should kill a process that exceeds its timeout and leave no temp file', async () => {
      const before = await thumbnailTempFiles();
      const startedAt = Date.now();

      await expect(runner.extractThumbnail(url, 1, 500)).rejects.toBeInstanceOf(
        FfmpegTimeoutError,
      );

      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(await thumbnailTempFiles()).toEqual(before);
    });
  });
});

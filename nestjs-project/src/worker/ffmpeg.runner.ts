import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { WORKER_LIMITS } from './worker.constants';

/** The child process exited with a non-zero code. */
export class FfmpegExitError extends Error {
  constructor(
    readonly binary: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(`${binary} exited with code ${exitCode}: ${stderr.slice(-500)}`);
    this.name = 'FfmpegExitError';
  }
}

/** The child process was killed by a signal it did not ask for (e.g. OOM) — transient. */
export class FfmpegKilledError extends Error {
  constructor(
    readonly binary: string,
    readonly signal: NodeJS.Signals,
  ) {
    super(`${binary} was killed by ${signal}`);
    this.name = 'FfmpegKilledError';
  }
}

/** The child process exceeded its time budget and was killed. */
export class FfmpegTimeoutError extends Error {
  constructor(
    readonly binary: string,
    readonly timeoutMs: number,
  ) {
    super(`${binary} killed after ${timeoutMs} ms`);
    this.name = 'FfmpegTimeoutError';
  }
}

export interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

export interface ProbeResult {
  format: {
    format_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
  };
  streams: ProbeStream[];
}

/**
 * Runs ffprobe/ffmpeg as child processes with an argument array and no shell
 * (no injection), a timeout that kills the child, and inputs read straight
 * from presigned URLs through HTTP Range (phase-03-videos/TD-14).
 */
@Injectable()
export class FfmpegRunner {
  async probe(
    url: string,
    timeoutMs: number = WORKER_LIMITS.PROBE_TIMEOUT_MS,
  ): Promise<ProbeResult> {
    const stdout = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ],
      timeoutMs,
    );
    const parsed = JSON.parse(stdout) as Partial<ProbeResult>;
    return { format: parsed.format ?? {}, streams: parsed.streams ?? [] };
  }

  /** Extracts one JPEG frame at `atSeconds`; the temp file never outlives the call. */
  async extractThumbnail(
    url: string,
    atSeconds: number,
    timeoutMs: number = WORKER_LIMITS.THUMBNAIL_TIMEOUT_MS,
  ): Promise<Buffer> {
    const output = join(tmpdir(), `thumbnail-${randomUUID()}.jpg`);
    try {
      await this.run(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          atSeconds.toFixed(3),
          '-i',
          url,
          '-frames:v',
          '1',
          '-f',
          'image2',
          '-y',
          output,
        ],
        timeoutMs,
      );
      return await readFile(output);
    } finally {
      await rm(output, { force: true });
    }
  }

  private run(
    binary: string,
    args: string[],
    timeoutMs: number,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (timedOut) return reject(new FfmpegTimeoutError(binary, timeoutMs));
        if (signal) return reject(new FfmpegKilledError(binary, signal));
        if (code !== 0)
          return reject(new FfmpegExitError(binary, code, stderr));
        resolve(stdout);
      });
    });
  }
}

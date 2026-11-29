import { randomUUID } from 'crypto';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import storageConfig from '../config/storage.config';
import { QueueModule } from '../queue/queue.module';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { UPLOAD_LIMITS } from '../videos/videos.constants';
import { FfmpegRunner } from './ffmpeg.runner';
import { VideoProcessor } from './video.processor';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const FIXTURES = join(__dirname, '__fixtures__');

/**
 * Real PostgreSQL + MinIO + ffmpeg (phase-03-videos/TD-13, TD-14, TD-15).
 * `handle(job)` is called directly and the module is not initialized, so this
 * suite never registers a pg-boss worker that would compete for jobs.
 */
describe('VideoProcessor (integration)', () => {
  let module: TestingModule;
  let processor: VideoProcessor;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channelId: string;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [databaseConfig, storageConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
        QueueModule,
      ],
      providers: [FfmpegRunner, VideoProcessor],
    }).compile();
    processor = module.get(VideoProcessor);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  }, 30000);

  afterAll(async () => {
    const client = module.get<S3Client>(S3_INTERNAL_CLIENT);
    for (const key of createdKeys) {
      await client.send(
        new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }),
      );
    }
    await cleanAllTables(dataSource);
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hashed' });
    const channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Owner', nickname: 'owner', user_id: user.id });
    channelId = channel.id;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** A video whose upload completed: original in storage, row `queued`. */
  async function queuedVideo(fixture: string): Promise<Video> {
    const id = randomUUID();
    const body = await readFile(join(FIXTURES, fixture));
    const originalKey = STORAGE_KEYS.original(id);
    await storage.putObject(originalKey, body, 'video/mp4');
    createdKeys.push(originalKey, STORAGE_KEYS.thumbnail(id));
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: id.replace(/-/g, '').slice(0, 11),
        channel_id: channelId,
        title: 'sample',
        processing_status: 'queued',
        original_file_name: fixture,
        content_type: 'video/mp4',
        size_bytes: body.length,
        part_size: UPLOAD_LIMITS.PART_SIZE_BYTES,
        part_count: 1,
        upload_id: null,
        upload_expires_at: new Date(Date.now() + 3600 * 1000),
        original_key: originalKey,
      }),
    );
  }

  const job = (videoId: string, retryCount = 0) => ({
    id: randomUUID(),
    data: { videoId },
    retryCount,
  });

  it('should take a valid video from queued to ready with duration, metadata and a JPEG thumbnail', async () => {
    const video = await queuedVideo('sample.mp4');

    const settlement = await processor.handle(job(video.id));

    expect(settlement.status).toBe('completed');
    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe('ready');
    expect(row.duration_seconds).toBeCloseTo(2, 1);
    expect(row.metadata).toMatchObject({
      streams: expect.arrayContaining([
        expect.objectContaining({ codecType: 'video', width: 320 }),
      ]) as unknown,
    });
    expect(row.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    const { url } = await storage.presignGetObjectInternal(row.thumbnail_key!);
    const jpeg = Buffer.from(await (await fetch(url)).arrayBuffer());
    expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  }, 60000);

  it('should acknowledge a redelivered job for a ready video without touching it', async () => {
    const video = await queuedVideo('sample.mp4');
    await processor.handle(job(video.id));
    const ready = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnailSize = await storage.headObject(ready.thumbnail_key!);
    const putSpy = jest.spyOn(storage, 'putObject');

    const settlement = await processor.handle(job(video.id));

    expect(settlement).toMatchObject({
      status: 'completed',
      output: { skipped: true },
    });
    expect(putSpy).not.toHaveBeenCalled();
    const after = await videoRepository.findOneByOrFail({ id: video.id });
    expect(after.updated_at).toEqual(ready.updated_at);
    await expect(storage.headObject(after.thumbnail_key!)).resolves.toBe(
      thumbnailSize,
    );
  }, 60000);

  it('should fail corrupt media as MEDIA_UNREADABLE on the first attempt, without retry', async () => {
    const video = await queuedVideo('corrupt.mp4');

    const settlement = await processor.handle(job(video.id, 0));

    expect(settlement.status).toBe('deadletter');
    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe('failed');
    expect(row.processing_error).toMatchObject({ code: 'MEDIA_UNREADABLE' });
    expect(row.thumbnail_key).toBeNull();
  }, 60000);

  it('should keep retrying a persistent transient error and write PROCESSING_FAILED only on the last of 3 retries', async () => {
    const video = await queuedVideo('sample.mp4');
    jest
      .spyOn(storage, 'presignGetObjectInternal')
      .mockRejectedValue(new Error('storage temporarily unavailable'));

    for (const retryCount of [0, 1, 2]) {
      const settlement = await processor.handle(job(video.id, retryCount));
      expect(settlement.status).toBe('failed');
      const row = await videoRepository.findOneByOrFail({ id: video.id });
      expect(row.processing_status).toBe('processing');
      expect(row.processing_error).toBeNull();
    }

    const last = await processor.handle(job(video.id, 3));

    expect(last.status).toBe('failed');
    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe('failed');
    expect(row.processing_error).toMatchObject({ code: 'PROCESSING_FAILED' });
  }, 60000);
});

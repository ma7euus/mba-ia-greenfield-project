import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import storageConfig from '../config/storage.config';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { UploadSessionSweeperService } from './upload-session-sweeper.service';
import { UPLOAD_SWEEPER } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

/** Real PostgreSQL (migrated schema) + real MinIO (phase-03-videos/TD-05, TD-11). */
describe('UploadSessionSweeperService (integration)', () => {
  let module: TestingModule;
  let sweeper: UploadSessionSweeperService;
  let videos: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let ownerId: string;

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
        VideosModule,
      ],
    }).compile();
    await module.init();
    sweeper = module.get(UploadSessionSweeperService);
    videos = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await abortAllMultipartUploads();
    await cleanAllTables(dataSource);
    await module.close();
  });

  beforeEach(async () => {
    await abortAllMultipartUploads();
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hashed' });
    await dataSource
      .getRepository(Channel)
      .save({ name: 'Owner', nickname: 'owner', user_id: user.id });
    ownerId = user.id;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function abortAllMultipartUploads(): Promise<void> {
    for (const upload of await storage.listMultipartUploads(
      STORAGE_KEYS.root,
    )) {
      await storage.abortMultipartUpload(upload.key, upload.uploadId);
    }
  }

  async function startSession(): Promise<Video> {
    const { id } = await videos.startUpload(ownerId, {
      fileName: 'aula.mp4',
      sizeBytes: 1048576,
      contentType: 'video/mp4',
    });
    return videoRepository.findOneByOrFail({ id });
  }

  async function expire(video: Video): Promise<void> {
    await videoRepository.update(
      { id: video.id },
      { upload_expires_at: new Date(Date.now() - 60 * 1000) },
    );
  }

  it('should mark an expired session as upload_expired and abort its multipart', async () => {
    const video = await startSession();
    await expire(video);

    await expect(sweeper.sweepExpired()).resolves.toBe(1);

    const swept = await videoRepository.findOneByOrFail({ id: video.id });
    expect(swept.processing_status).toBe('upload_expired');
    expect(swept.upload_id).toBeNull();
    await expect(
      storage.listMultipartUploads(video.original_key),
    ).resolves.toEqual([]);
  });

  it('should leave a session that is still within its deadline untouched', async () => {
    const video = await startSession();

    await expect(sweeper.sweepExpired()).resolves.toBe(0);

    const kept = await videoRepository.findOneByOrFail({ id: video.id });
    expect(kept.processing_status).toBe('uploading');
    expect(kept.upload_id).toBe(video.upload_id);
    await expect(
      storage.listMultipartUploads(video.original_key),
    ).resolves.toHaveLength(1);
  });

  it('should abort a multipart with no matching row once it is past the grace period', async () => {
    const orphanKey = STORAGE_KEYS.original(randomUUID());
    const orphanUploadId = await storage.createMultipartUpload(
      orphanKey,
      'video/mp4',
    );
    const live = await startSession();
    const pastGrace = Date.now() + UPLOAD_SWEEPER.ORPHAN_GRACE_MS + 60 * 1000;

    await expect(sweeper.sweepOrphans(pastGrace)).resolves.toBe(1);

    const remaining = await storage.listMultipartUploads(STORAGE_KEYS.root);
    expect(remaining.map((upload) => upload.uploadId)).not.toContain(
      orphanUploadId,
    );
    expect(remaining.map((upload) => upload.uploadId)).toContain(
      live.upload_id,
    );
  });

  it('should not abort a multipart younger than the grace period, even without a row', async () => {
    const orphanKey = STORAGE_KEYS.original(randomUUID());
    const uploadId = await storage.createMultipartUpload(
      orphanKey,
      'video/mp4',
    );

    await expect(sweeper.sweepOrphans()).resolves.toBe(0);

    await expect(storage.listMultipartUploads(orphanKey)).resolves.toEqual([
      expect.objectContaining({ uploadId }),
    ]);
  });

  it('should change nothing on a second consecutive run', async () => {
    const video = await startSession();
    await expire(video);
    await sweeper.sweepExpired();
    const afterFirst = await videoRepository.findOneByOrFail({ id: video.id });

    await expect(sweeper.sweepExpired()).resolves.toBe(0);
    await expect(sweeper.sweepOrphans()).resolves.toBe(0);

    const afterSecond = await videoRepository.findOneByOrFail({
      id: video.id,
    });
    expect(afterSecond.updated_at).toEqual(afterFirst.updated_at);
    expect(afterSecond.processing_status).toBe('upload_expired');
  });
});

import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PgBoss } from 'pg-boss';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import storageConfig from '../config/storage.config';
import { PG_BOSS, QUEUE_NAMES } from '../queue/queue.constants';
import { STORAGE_KEYS } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideosModule } from './videos.module';
import { generatePublicId } from './public-id.util';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

/** Real PostgreSQL (migrated schema) + real MinIO. */
describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let ownerId: string;
  let channelId: string;
  const openUploads: { key: string; uploadId: string }[] = [];

  beforeAll(async () => {
    process.env.S3_PUBLIC_ENDPOINT = process.env.S3_INTERNAL_ENDPOINT;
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
    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    for (const { key, uploadId } of openUploads) {
      await storage.abortMultipartUpload(key, uploadId);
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
    ownerId = user.id;
    channelId = channel.id;
  });

  describe('startUpload', () => {
    it('should persist an uploading draft in the owner channel with a live multipart session', async () => {
      const result = await service.startUpload(ownerId, {
        fileName: 'aula.mp4',
        sizeBytes: 104857600,
        contentType: 'video/mp4',
      });

      const row = await videoRepository.findOneByOrFail({ id: result.id });
      expect(row).toMatchObject({
        public_id: result.publicId,
        channel_id: channelId,
        title: 'aula',
        status: 'draft',
        processing_status: 'uploading',
        size_bytes: 104857600,
        part_size: 67108864,
        part_count: 2,
        original_key: `videos/${result.id}/original`,
      });
      expect(row.upload_id).toEqual(expect.any(String));

      const uploads = await storage.listMultipartUploads(row.original_key);
      expect(uploads.map((upload) => upload.uploadId)).toContain(row.upload_id);
      openUploads.push({ key: row.original_key, uploadId: row.upload_id! });
    });

    it('should abort the multipart when the draft row cannot be inserted', async () => {
      const saveSpy = jest
        .spyOn(Repository.prototype, 'save')
        .mockRejectedValueOnce(new Error('insert failed'));
      const createSpy = jest.spyOn(storage, 'createMultipartUpload');

      await expect(
        service.startUpload(ownerId, {
          fileName: 'aula.mp4',
          sizeBytes: 1048576,
          contentType: 'video/mp4',
        }),
      ).rejects.toThrow('insert failed');

      const key = createSpy.mock.calls[0][0];
      await expect(storage.listMultipartUploads(key)).resolves.toEqual([]);
      await expect(videoRepository.count()).resolves.toBe(0);
      saveSpy.mockRestore();
      createSpy.mockRestore();
    });
  });

  describe('resume via part listing', () => {
    it('should list only the confirmed parts and complete the set after re-sending the missing one', async () => {
      const MIB = 1024 * 1024;
      const session = await service.startUpload(ownerId, {
        fileName: 'aula.mp4',
        sizeBytes: 64 * MIB + MIB,
        contentType: 'video/mp4',
      });
      const row = await videoRepository.findOneByOrFail({ id: session.id });
      openUploads.push({ key: row.original_key, uploadId: row.upload_id! });
      const { parts } = await service.requestPartUrls(
        ownerId,
        session.publicId,
        { partNumbers: [1, 2] },
      );
      const put = async (url: string, size: number) => {
        const response = await fetch(url, {
          method: 'PUT',
          body: new Uint8Array(Buffer.alloc(size, 0x61)),
        });
        expect(response.status).toBe(200);
      };

      await put(parts[0].url, 64 * MIB);
      const afterFirst = await service.listUploadedParts(
        ownerId,
        session.publicId,
      );
      expect(afterFirst.parts).toEqual([
        expect.objectContaining({ partNumber: 1, size: 64 * MIB }),
      ]);

      await put(parts[1].url, MIB);
      const afterSecond = await service.listUploadedParts(
        ownerId,
        session.publicId,
      );
      expect(
        afterSecond.parts.map((part) => [part.partNumber, part.size]),
      ).toEqual([
        [1, 64 * MIB],
        [2, MIB],
      ]);
    }, 60000);
  });

  describe('completeUpload', () => {
    const MIB = 1024 * 1024;
    let boss: PgBoss;

    beforeAll(() => {
      boss = module.get<PgBoss>(PG_BOSS);
    });

    beforeEach(async () => {
      await boss.deleteAllJobs(QUEUE_NAMES.VIDEO_PROCESS);
    });

    async function uploadedSession(): Promise<Video> {
      const session = await service.startUpload(ownerId, {
        fileName: 'aula.mp4',
        sizeBytes: 64 * MIB + MIB,
        contentType: 'video/mp4',
      });
      const { parts } = await service.requestPartUrls(
        ownerId,
        session.publicId,
        { partNumbers: [1, 2] },
      );
      for (const [index, size] of [64 * MIB, MIB].entries()) {
        const response = await fetch(parts[index].url, {
          method: 'PUT',
          body: new Uint8Array(Buffer.alloc(size, 0x61)),
        });
        expect(response.status).toBe(200);
      }
      return videoRepository.findOneByOrFail({ id: session.id });
    }

    const jobsFor = (videoId: string) =>
      boss.findJobs(QUEUE_NAMES.VIDEO_PROCESS, { key: videoId });

    it('should mark the video queued and insert exactly one job with its id', async () => {
      const video = await uploadedSession();

      const result = await service.completeUpload(ownerId, video.public_id);

      expect(result).toEqual({
        publicId: video.public_id,
        processingStatus: 'queued',
      });
      const row = await videoRepository.findOneByOrFail({ id: video.id });
      // The live video-worker (Compose) may already have claimed the job, so the
      // row can be past `queued`; the contract is that it left `uploading`.
      expect(row.processing_status).not.toBe('uploading');
      expect(row.upload_id).toBeNull();
      const jobs = await jobsFor(video.id);
      expect(jobs).toHaveLength(1);
      expect(jobs[0].data).toEqual({ videoId: video.id });
      await expect(storage.headObject(video.original_key)).resolves.toBe(
        65 * MIB,
      );
    }, 60000);

    it('should not create a second job when completion is repeated', async () => {
      const video = await uploadedSession();
      await service.completeUpload(ownerId, video.public_id);

      const repeated = await service.completeUpload(ownerId, video.public_id);

      expect(repeated.processingStatus).toBe('queued');
      await expect(jobsFor(video.id)).resolves.toHaveLength(1);
    }, 60000);

    it('should roll back to uploading when the job insert fails', async () => {
      const video = await uploadedSession();
      jest
        .spyOn(boss, 'send')
        .mockRejectedValueOnce(new Error('queue insert failed'));

      await expect(
        service.completeUpload(ownerId, video.public_id),
      ).rejects.toThrow('queue insert failed');

      const row = await videoRepository.findOneByOrFail({ id: video.id });
      expect(row.processing_status).toBe('uploading');
      expect(row.upload_id).toBe(video.upload_id);
      await expect(jobsFor(video.id)).resolves.toHaveLength(0);
      jest.restoreAllMocks();
    }, 60000);

    it('should reach queued when the storage already completed the object before a retried call', async () => {
      const video = await uploadedSession();
      const parts = await storage.listParts(
        video.original_key,
        video.upload_id!,
      );
      await storage.completeMultipartUpload(
        video.original_key,
        video.upload_id!,
        parts,
      );

      const result = await service.completeUpload(ownerId, video.public_id);

      expect(result.processingStatus).toBe('queued');
      await expect(jobsFor(video.id)).resolves.toHaveLength(1);
    }, 60000);
  });

  describe('read URLs', () => {
    const ORIGINAL = Buffer.from(
      Array.from({ length: 4096 }, (_, i) => i % 251),
    );
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    /** A video whose original is complete in storage, in the given state. */
    async function storedVideo(
      processingStatus: 'queued' | 'ready',
    ): Promise<Video> {
      const video = await videoRepository.save(
        videoRepository.create({
          public_id: generatePublicId(),
          channel_id: channelId,
          title: 'aula',
          processing_status: processingStatus,
          original_file_name: 'aula final.mp4',
          content_type: 'video/mp4',
          size_bytes: ORIGINAL.length,
          part_size: 67108864,
          part_count: 1,
          upload_id: null,
          upload_expires_at: new Date(Date.now() + 3600 * 1000),
          original_key: 'pending',
        }),
      );
      video.original_key = STORAGE_KEYS.original(video.id);
      await storage.putObject(video.original_key, ORIGINAL, 'video/mp4');
      if (processingStatus === 'ready') {
        video.thumbnail_key = STORAGE_KEYS.thumbnail(video.id);
        await storage.putObject(video.thumbnail_key, JPEG, 'image/jpeg');
      }
      return videoRepository.save(video);
    }

    it('should return a stream URL whose storage answers Range with 206 and 416 out of bounds', async () => {
      const video = await storedVideo('ready');

      const { url } = await service.getPlaybackUrl(ownerId, video.public_id);

      const partial = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get('content-range')).toBe(
        `bytes 0-1023/${ORIGINAL.length}`,
      );
      expect(Buffer.from(await partial.arrayBuffer())).toEqual(
        ORIGINAL.subarray(0, 1024),
      );
      const outOfRange = await fetch(url, {
        headers: { Range: `bytes=${ORIGINAL.length + 10}-` },
      });
      expect(outOfRange.status).toBe(416);
    });

    it('should return a download URL served with Content-Disposition: attachment and the original bytes', async () => {
      const video = await storedVideo('queued');

      const { url } = await service.getDownloadUrl(ownerId, video.public_id);

      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toMatch(
        /^attachment; filename="aula final\.mp4"/,
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(ORIGINAL);
    });

    it('should serve the thumbnail only once ready', async () => {
      const queued = await storedVideo('queued');
      await expect(
        service.getThumbnailUrl(ownerId, queued.public_id),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });

      const ready = await storedVideo('ready');
      const { url } = await service.getThumbnailUrl(ownerId, ready.public_id);

      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(JPEG);
    });
  });
});

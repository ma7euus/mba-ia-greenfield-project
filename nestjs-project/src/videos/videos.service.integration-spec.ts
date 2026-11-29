import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideosModule } from './videos.module';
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
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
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
});

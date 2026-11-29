import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { STORAGE_KEYS } from '../../storage/storage-keys';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { UPLOAD_LIMITS } from '../videos.constants';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

/**
 * Runs against the migrated schema (synchronize: false) so the constraints
 * under test are the ones CreateVideos creates, not ones TypeORM would infer
 * (phase-03-videos/TD-07).
 */
describe('Video entity (integration, migrated schema)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES, { synchronize: false });
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await userRepository.save(
      userRepository.create({
        email: `video_owner_${++counter}@example.com`,
        password: 'hashed',
      }),
    );
    channel = await channelRepository.save(
      channelRepository.create({
        name: 'Owner Channel',
        nickname: `owner_${counter}`,
        user_id: user.id,
      }),
    );
  });

  function buildVideoRow(
    overrides: Partial<
      Omit<Video, 'channel' | 'metadata' | 'processing_error'>
    > = {},
  ) {
    const id = randomUUID();
    return {
      id,
      public_id: `pid${String(++counter).padStart(8, '0')}`,
      channel_id: channel.id,
      title: 'aula',
      original_file_name: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 104857600,
      part_size: UPLOAD_LIMITS.PART_SIZE_BYTES,
      part_count: 2,
      upload_id: 'upload-id',
      upload_expires_at: new Date(Date.now() + 24 * 3600 * 1000),
      original_key: STORAGE_KEYS.original(id),
      ...overrides,
    };
  }

  it('should reject a duplicate public_id inserted directly into the migrated table', async () => {
    const publicId = 'dupPublicId';
    const insert = (row: ReturnType<typeof buildVideoRow>) =>
      dataSource.query(
        `INSERT INTO videos (id, public_id, channel_id, title, original_file_name, content_type,
           size_bytes, part_size, part_count, upload_id, upload_expires_at, original_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          row.id,
          row.public_id,
          row.channel_id,
          row.title,
          row.original_file_name,
          row.content_type,
          row.size_bytes,
          row.part_size,
          row.part_count,
          row.upload_id,
          row.upload_expires_at,
          row.original_key,
        ],
      );

    await insert(buildVideoRow({ public_id: publicId }));

    await expect(
      insert(buildVideoRow({ public_id: publicId })),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('should reject a video whose channel_id does not exist', async () => {
    await expect(
      videoRepository.insert(buildVideoRow({ channel_id: randomUUID() })),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('should default status to draft and processing_status to uploading', async () => {
    const row = buildVideoRow();
    await videoRepository.insert(row);

    const saved = await videoRepository.findOneByOrFail({ id: row.id });

    expect(saved.status).toBe('draft');
    expect(saved.processing_status).toBe('uploading');
    expect(saved.thumbnail_key).toBeNull();
    expect(saved.duration_seconds).toBeNull();
    expect(saved.metadata).toBeNull();
    expect(saved.processing_error).toBeNull();
  });

  it('should store and read back size_bytes at the 10 GiB limit without loss', async () => {
    const row = buildVideoRow({
      size_bytes: UPLOAD_LIMITS.MAX_SIZE_BYTES,
      part_count: 160,
    });
    await videoRepository.insert(row);

    const saved = await videoRepository.findOneByOrFail({ id: row.id });

    expect(saved.size_bytes).toBe(10737418240);
  });
});

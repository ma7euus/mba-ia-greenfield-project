import { DataSource } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { CreateUsersAndChannels1775687773260 } from './migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from './migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1795915788940 } from './migrations/1795915788940-CreateVideos';
import { Video } from '../videos/entities/video.entity';
import { createTestDataSource } from '../test/create-test-data-source';

const MANAGED_TABLES = [
  'videos',
  'users',
  'channels',
  'refresh_tokens',
  'verification_tokens',
];
const VIDEO_ENUM_TYPES = [
  'videos_status_enum',
  'videos_processing_status_enum',
];

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      {
        synchronize: false,
        migrations: [
          CreateUsersAndChannels1775687773260,
          CreateAuthTokens1777579850478,
          CreateVideos1795915788940,
        ],
      },
    );

    await dataSource.initialize();

    await dataSource.query(
      `DROP TABLE IF EXISTS ${MANAGED_TABLES.join(', ')}, migrations`,
    );
    await dataSource.query(
      'DROP TYPE IF EXISTS "public"."verification_tokens_type_enum"',
    );
    for (const enumType of VIDEO_ENUM_TYPES) {
      await dataSource.query(`DROP TYPE IF EXISTS "public"."${enumType}"`);
    }
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      try {
        // Restore the shared schema after testing the rollback.
        await dataSource.runMigrations();
      } finally {
        await dataSource.destroy();
      }
    }
  });

  async function existingVideoEnumTypes(): Promise<string[]> {
    const rows = await dataSource.query<{ typname: string }[]>(
      `SELECT typname FROM pg_type WHERE typname = ANY($1::text[]) ORDER BY typname`,
      [VIDEO_ENUM_TYPES],
    );
    return rows.map((row) => row.typname);
  }

  it('should apply all migrations and create all five tables', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations).toHaveLength(3);

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    const tableNames = result.map((r) => r.table_name);
    expect(tableNames).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
      'videos',
    ]);
    await expect(existingVideoEnumTypes()).resolves.toEqual([
      'videos_processing_status_enum',
      'videos_status_enum',
    ]);
  });

  it('should revert CreateVideos and remove only the videos table and its enums', async () => {
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    expect(result.map((r) => r.table_name)).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
    ]);
    await expect(existingVideoEnumTypes()).resolves.toEqual([]);
  });

  it('should re-apply CreateVideos after the revert', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations.map((migration) => migration.name)).toEqual([
      'CreateVideos1795915788940',
    ]);
    await dataSource.undoLastMigration();
  });

  it('should revert the last migration and remove token tables', async () => {
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [['refresh_tokens', 'verification_tokens']],
    );
    expect(result).toHaveLength(0);
  });
});

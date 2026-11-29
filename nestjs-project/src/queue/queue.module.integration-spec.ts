import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PgBoss } from 'pg-boss';
import { DataSource } from 'typeorm';
import databaseConfig from '../config/database.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { PG_BOSS, QUEUE_NAMES } from './queue.constants';
import { QueueModule } from './queue.module';

/**
 * Compiles QueueModule against the real database: its factory starts pg-boss,
 * provisions the `pgboss` schema and creates `video.process` (phase-03-videos/TD-12).
 */
describe('QueueModule (integration)', () => {
  it('should compile, provision the pgboss schema and register video.process with retryLimit 3', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig] }),
        QueueModule,
      ],
    }).compile();
    await module.init();
    const boss = module.get<PgBoss>(PG_BOSS);

    const queue = await boss.getQueue(QUEUE_NAMES.VIDEO_PROCESS);
    expect(queue).toMatchObject({
      name: QUEUE_NAMES.VIDEO_PROCESS,
      retryLimit: 3,
      retryBackoff: true,
    });

    const dataSource: DataSource = createTestDataSource([], {
      synchronize: false,
    });
    await dataSource.initialize();
    const [{ exists }] = (await dataSource.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss') AS exists`,
    )) as { exists: boolean }[];
    expect(exists).toBe(true);
    await dataSource.destroy();

    await module.close();
  }, 30000);
});

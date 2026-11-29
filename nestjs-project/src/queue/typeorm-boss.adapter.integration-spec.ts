import { randomUUID } from 'crypto';
import { PgBoss } from 'pg-boss';
import { DataSource } from 'typeorm';
import { createTestDataSource } from '../test/create-test-data-source';
import { QUEUE_NAMES, VIDEO_PROCESS_QUEUE_OPTIONS } from './queue.constants';
import { fromTypeOrm } from './typeorm-boss.adapter';

/** Real PostgreSQL + real pg-boss (phase-03-videos/TD-12, TD-13). */
describe('fromTypeOrm adapter (integration)', () => {
  let dataSource: DataSource;
  let boss: PgBoss;

  beforeAll(async () => {
    dataSource = createTestDataSource([], { synchronize: false });
    await dataSource.initialize();
    boss = new PgBoss({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT ?? 5432),
      database: process.env.DB_DATABASE ?? process.env.DB_NAME,
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
    });
    await boss.start();
    await boss.createQueue(
      QUEUE_NAMES.VIDEO_PROCESS,
      VIDEO_PROCESS_QUEUE_OPTIONS,
    );
  });

  afterAll(async () => {
    await boss.stop({ graceful: false });
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await boss.deleteAllJobs(QUEUE_NAMES.VIDEO_PROCESS);
  });

  async function findJobsByKey(videoId: string): Promise<unknown[]> {
    return boss.findJobs(QUEUE_NAMES.VIDEO_PROCESS, { key: videoId });
  }

  it('should persist the job when the surrounding transaction commits', async () => {
    const videoId = randomUUID();

    await dataSource.transaction(async (manager) => {
      const jobId = await boss.send(
        QUEUE_NAMES.VIDEO_PROCESS,
        { videoId },
        { db: fromTypeOrm(manager.queryRunner!), singletonKey: videoId },
      );
      expect(jobId).toEqual(expect.any(String));
    });

    await expect(findJobsByKey(videoId)).resolves.toHaveLength(1);
  });

  it('should leave no job when the surrounding transaction rolls back', async () => {
    const videoId = randomUUID();

    await expect(
      dataSource.transaction(async (manager) => {
        await boss.send(
          QUEUE_NAMES.VIDEO_PROCESS,
          { videoId },
          { db: fromTypeOrm(manager.queryRunner!), singletonKey: videoId },
        );
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    await expect(findJobsByKey(videoId)).resolves.toHaveLength(0);
  });

  it('should keep a single job when the same singletonKey is sent twice while pending', async () => {
    const videoId = randomUUID();

    const first = await boss.send(
      QUEUE_NAMES.VIDEO_PROCESS,
      { videoId },
      { singletonKey: videoId },
    );
    const second = await boss.send(
      QUEUE_NAMES.VIDEO_PROCESS,
      { videoId },
      { singletonKey: videoId },
    );

    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
    await expect(findJobsByKey(videoId)).resolves.toHaveLength(1);
  });
});

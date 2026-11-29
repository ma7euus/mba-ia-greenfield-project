import { SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
import { PgBoss } from 'pg-boss';
import { DataSource } from 'typeorm';
import { PG_BOSS } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { UploadSessionSweeperTrigger } from '../videos/upload-session-sweeper.trigger';
import { WorkerModule } from './worker.module';

/**
 * Compiles the worker root module against the real database and queue.
 * Integration suffix because the TypeORM and pg-boss factories connect on init
 * (phase-03-videos/TD-14).
 */
describe('WorkerModule (integration)', () => {
  let module: TestingModule;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init();
  }, 30000);

  afterAll(async () => {
    await module?.close();
  });

  it('should wire the database, storage and queue the worker needs', () => {
    expect(module.get(DataSource).isInitialized).toBe(true);
    expect(module.get(StorageService)).toBeInstanceOf(StorageService);
    expect(module.get<PgBoss>(PG_BOSS)).toBeInstanceOf(PgBoss);
  });

  it('should not schedule the upload sweeper (no ScheduleModule in the worker)', () => {
    expect(() => module.get(SchedulerRegistry, { strict: false })).toThrow();
    expect(() =>
      module.get(UploadSessionSweeperTrigger, { strict: false }),
    ).toThrow();
  });
});

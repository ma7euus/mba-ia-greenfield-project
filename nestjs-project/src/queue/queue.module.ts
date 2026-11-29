import {
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import databaseConfig from '../config/database.config';
import {
  PG_BOSS,
  QUEUE_NAMES,
  VIDEO_PROCESS_QUEUE_OPTIONS,
} from './queue.constants';

/** Stops pg-boss (workers + pool) when the Nest application shuts down. */
@Injectable()
class PgBossLifecycle implements OnApplicationShutdown {
  constructor(@Inject(PG_BOSS) private readonly boss: PgBoss) {}

  async onApplicationShutdown(): Promise<void> {
    await this.boss.stop({ graceful: true });
  }
}

/**
 * PostgreSQL-backed job queue (phase-03-videos/TD-12). Reuses the connection
 * parameters of the single `databaseConfig` factory and provisions the
 * `pgboss` schema plus the `video.process` queue on startup.
 */
@Module({
  providers: [
    {
      provide: PG_BOSS,
      inject: [databaseConfig.KEY],
      useFactory: async (
        db: ConfigType<typeof databaseConfig>,
      ): Promise<PgBoss> => {
        const logger = new Logger('PgBoss');
        const boss = new PgBoss({
          host: db.host,
          port: db.port,
          database: db.name,
          user: db.username,
          password: db.password,
        });
        boss.on('error', (error: Error) => logger.error(error.message));
        await boss.start();
        await boss.createQueue(
          QUEUE_NAMES.VIDEO_PROCESS,
          VIDEO_PROCESS_QUEUE_OPTIONS,
        );
        return boss;
      },
    },
    PgBossLifecycle,
  ],
  exports: [PG_BOSS],
})
export class QueueModule {}

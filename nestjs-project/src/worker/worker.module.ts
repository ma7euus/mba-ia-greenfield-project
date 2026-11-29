import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from '../config/database.config';
import { envValidationSchema } from '../config/env.validation';
import storageConfig from '../config/storage.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';

/**
 * Root module of the video worker process (phase-03-videos/TD-14). It shares
 * the TypeORM model, config and storage/queue integrations with the API, but
 * has no HTTP controllers and does NOT import ScheduleModule, so the upload
 * sweeper only runs in the API (phase-03-videos/TD-11).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, storageConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: typeOrmOptionsFactory,
    }),
    StorageModule,
    QueueModule,
  ],
})
export class WorkerModule {}

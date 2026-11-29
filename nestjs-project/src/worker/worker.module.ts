import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from '../config/database.config';
import { envValidationSchema } from '../config/env.validation';
import storageConfig from '../config/storage.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { FfmpegRunner } from './ffmpeg.runner';
import { VideoProcessor } from './video.processor';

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
    // Video → Channel → User relations need their metadata in this process too;
    // the worker only reads and writes `videos`.
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
    QueueModule,
  ],
  providers: [FfmpegRunner, VideoProcessor],
})
export class WorkerModule {}

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import {
  VIDEO_PROCESSING_STATUS,
  VIDEO_STATUS,
  type ProcessingErrorCode,
  type VideoProcessingStatus,
  type VideoStatus,
} from '../videos.constants';

/** Summary of the ffprobe output kept on `ready` (phase-03-videos/TD-14). */
export interface VideoMetadata {
  formatName: string | null;
  bitRate: number | null;
  sizeBytes: number | null;
  streams: {
    codecType: string | null;
    codecName: string | null;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
  }[];
}

export interface VideoProcessingError {
  code: ProcessingErrorCode;
  message: string;
}

/**
 * Data Model → Video (phase-03-videos/TD-06, TD-07, TD-02, TD-05).
 * `size_bytes` is bigint because the 10 GiB limit exceeds int4; TypeORM returns
 * bigint columns as strings, so the transformer exposes them as numbers.
 */
@Entity('videos')
@Index('IDX_videos_processing_status_upload_expires_at', [
  'processing_status',
  'upload_expires_at',
])
export class Video {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('UQ_videos_public_id', { unique: true })
  @Column({ type: 'varchar', length: 11 })
  public_id: string;

  @Index('IDX_videos_channel_id')
  @Column({ type: 'uuid' })
  channel_id: string;

  @ManyToOne(() => Channel, {
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'channel_id' })
  channel: Channel;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({
    type: 'enum',
    enum: Object.values(VIDEO_STATUS),
    default: VIDEO_STATUS.DRAFT,
  })
  status: VideoStatus;

  @Column({
    type: 'enum',
    enum: Object.values(VIDEO_PROCESSING_STATUS),
    default: VIDEO_PROCESSING_STATUS.UPLOADING,
  })
  processing_status: VideoProcessingStatus;

  @Column({ type: 'varchar', length: 255 })
  original_file_name: string;

  @Column({ type: 'varchar', length: 255 })
  content_type: string;

  @Column({
    type: 'bigint',
    transformer: {
      to: (value: number) => value,
      from: (value: string | null) => (value === null ? null : Number(value)),
    },
  })
  size_bytes: number;

  @Column({ type: 'integer' })
  part_size: number;

  @Column({ type: 'integer' })
  part_count: number;

  @Column({ type: 'varchar', length: 1024, nullable: true })
  upload_id: string | null;

  @Column({ type: 'timestamptz' })
  upload_expires_at: Date;

  @Column({ type: 'varchar', length: 255 })
  original_key: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  thumbnail_key: string | null;

  @Column({
    type: 'numeric',
    precision: 12,
    scale: 3,
    nullable: true,
    transformer: {
      to: (value: number | null) => value,
      from: (value: string | null) => (value === null ? null : Number(value)),
    },
  })
  duration_seconds: number | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: VideoMetadata | null;

  @Column({ type: 'jsonb', nullable: true })
  processing_error: VideoProcessingError | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}

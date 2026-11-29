import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  READ_URL_TTL_SECONDS,
  S3_INTERNAL_CLIENT,
  S3_PUBLIC_CLIENT,
  UPLOAD_PART_URL_TTL_SECONDS,
} from './storage.constants';

export interface UploadedPart {
  partNumber: number;
  size: number;
  etag: string;
}

export interface MultipartUploadSummary {
  key: string;
  uploadId: string;
  initiated: Date | undefined;
}

export interface PresignedUrl {
  url: string;
  expiresAt: Date;
}

export interface PresignGetOptions {
  /** e.g. `attachment; filename="video.mp4"` for downloads (phase-03-videos/TD-08). */
  contentDisposition?: string;
  expiresInSeconds?: number;
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly bucket: string;

  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly internalClient: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly publicClient: S3Client,
    @Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = storage.bucket;
  }

  onModuleDestroy(): void {
    this.internalClient.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const output = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!output.UploadId) {
      throw new Error(`CreateMultipartUpload returned no UploadId for ${key}`);
    }
    return output.UploadId;
  }

  /** Presigned UploadPart for the client, signed with the public endpoint. */
  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<PresignedUrl> {
    const url = await getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: UPLOAD_PART_URL_TTL_SECONDS },
    );
    return { url, expiresAt: this.expiry(UPLOAD_PART_URL_TTL_SECONDS) };
  }

  /** Every part the storage has confirmed, following pagination, by part number. */
  async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;
    do {
      const output = await this.internalClient.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const part of output.Parts ?? []) {
        parts.push({
          partNumber: part.PartNumber ?? 0,
          size: part.Size ?? 0,
          etag: part.ETag ?? '',
        });
      }
      marker = output.IsTruncated ? output.NextPartNumberMarker : undefined;
    } while (marker);
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Pick<UploadedPart, 'partNumber' | 'etag'>[],
  ): Promise<void> {
    await this.internalClient.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((part) => ({
            PartNumber: part.partNumber,
            ETag: part.etag,
          })),
        },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.internalClient.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /**
   * Every in-progress multipart upload whose key starts with `prefix`, following
   * pagination. The prefix is applied here instead of in the request: MinIO only
   * honours `Prefix` on ListMultipartUploads when it equals a full object key
   * (a partial prefix such as `videos/` returns nothing), while filtering the
   * unprefixed listing works the same on MinIO and AWS S3.
   */
  async listMultipartUploads(
    prefix: string,
  ): Promise<MultipartUploadSummary[]> {
    const uploads: MultipartUploadSummary[] = [];
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    do {
      const output = await this.internalClient.send(
        new ListMultipartUploadsCommand({
          Bucket: this.bucket,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
      );
      for (const upload of output.Uploads ?? []) {
        if (upload.Key?.startsWith(prefix) && upload.UploadId) {
          uploads.push({
            key: upload.Key,
            uploadId: upload.UploadId,
            initiated: upload.Initiated,
          });
        }
      }
      if (output.IsTruncated) {
        keyMarker = output.NextKeyMarker;
        uploadIdMarker = output.NextUploadIdMarker;
      } else {
        keyMarker = undefined;
      }
    } while (keyMarker);
    return uploads;
  }

  /** Object size in bytes, or `null` when the object does not exist. */
  async headObject(key: string): Promise<number | null> {
    try {
      const output = await this.internalClient.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return output.ContentLength ?? 0;
    } catch (error) {
      if (this.isNotFound(error)) return null;
      throw error;
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /** Presigned GET for the client, signed with the public endpoint. */
  async presignGetObject(
    key: string,
    options: PresignGetOptions = {},
  ): Promise<PresignedUrl> {
    return this.presignGet(this.publicClient, key, options);
  }

  /** Presigned GET reachable inside Compose — input for the worker's ffprobe/ffmpeg. */
  async presignGetObjectInternal(
    key: string,
    options: PresignGetOptions = {},
  ): Promise<PresignedUrl> {
    return this.presignGet(this.internalClient, key, options);
  }

  private async presignGet(
    client: S3Client,
    key: string,
    options: PresignGetOptions,
  ): Promise<PresignedUrl> {
    const ttl = options.expiresInSeconds ?? READ_URL_TTL_SECONDS;
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: ttl },
    );
    return { url, expiresAt: this.expiry(ttl) };
  }

  private expiry(seconds: number): Date {
    return new Date(Date.now() + seconds * 1000);
  }

  private isNotFound(error: unknown): boolean {
    const candidate = error as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    };
    return (
      candidate?.name === 'NotFound' ||
      candidate?.name === 'NoSuchKey' ||
      candidate?.$metadata?.httpStatusCode === 404
    );
  }
}

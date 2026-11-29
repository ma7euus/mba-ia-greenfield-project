import { randomUUID } from 'crypto';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { STORAGE_KEYS } from './storage-keys';
import { S3_INTERNAL_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

/**
 * Runs against the real MinIO from Compose. The Jest process lives inside the
 * Compose network, so the "public" endpoint is pointed at the internal service
 * name here; the host-side reachability of public URLs is checked in SI-03.12.
 */
describe('StorageService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let internalClient: S3Client;
  const createdKeys: string[] = [];

  const part1 = Buffer.alloc(5 * MIB, 0x61); // S3 minimum size for non-final parts
  const part2 = Buffer.from('final-part-bytes');
  const totalSize = part1.length + part2.length;

  beforeAll(async () => {
    process.env.S3_PUBLIC_ENDPOINT = process.env.S3_INTERNAL_ENDPOINT;
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await module.init();
    storage = module.get(StorageService);
    internalClient = module.get<S3Client>(S3_INTERNAL_CLIENT);
  });

  afterAll(async () => {
    const bucket = process.env.S3_BUCKET;
    for (const key of createdKeys) {
      await internalClient.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: key }),
      );
    }
    await module.close();
  });

  async function uploadPartViaUrl(url: string, body: Buffer): Promise<void> {
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBeTruthy();
  }

  async function uploadTwoPartObject(key: string): Promise<void> {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url1 = await storage.presignUploadPart(key, uploadId, 1);
    const url2 = await storage.presignUploadPart(key, uploadId, 2);
    await uploadPartViaUrl(url1.url, part1);
    await uploadPartViaUrl(url2.url, part2);
    const parts = await storage.listParts(key, uploadId);
    await storage.completeMultipartUpload(key, uploadId, parts);
    createdKeys.push(key);
  }

  it('should sign UploadPart URLs without checksum query parameters', async () => {
    const key = STORAGE_KEYS.original(randomUUID());
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const { url, expiresAt } = await storage.presignUploadPart(
      key,
      uploadId,
      1,
    );

    expect(url).not.toMatch(/x-amz-checksum/i);
    expect(url).not.toMatch(/x-amz-sdk-checksum-algorithm/i);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 59 * 60 * 1000);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should accept a plain PUT on the presigned part URL and list it with its size', async () => {
    const key = STORAGE_KEYS.original(randomUUID());
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const { url } = await storage.presignUploadPart(key, uploadId, 1);

    await uploadPartViaUrl(url, part1);
    const parts = await storage.listParts(key, uploadId);

    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ partNumber: 1, size: part1.length });
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should complete the multipart and report the total size via HeadObject', async () => {
    const key = STORAGE_KEYS.original(randomUUID());

    await uploadTwoPartObject(key);

    await expect(storage.headObject(key)).resolves.toBe(totalSize);
  });

  it('should return null from HeadObject when the object does not exist', async () => {
    await expect(
      storage.headObject(STORAGE_KEYS.original(randomUUID())),
    ).resolves.toBeNull();
  });

  it('should serve ranged reads with 206 and reject unsatisfiable ranges with 416', async () => {
    const key = STORAGE_KEYS.original(randomUUID());
    await uploadTwoPartObject(key);
    const { url } = await storage.presignGetObject(key);

    const ranged = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
    const body = Buffer.from(await ranged.arrayBuffer());

    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe(
      `bytes 0-1023/${totalSize}`,
    );
    expect(body.length).toBe(1024);
    expect(body.equals(part1.subarray(0, 1024))).toBe(true);

    const outOfRange = await fetch(url, {
      headers: { Range: `bytes=${totalSize + 10}-${totalSize + 20}` },
    });
    await outOfRange.arrayBuffer();
    expect(outOfRange.status).toBe(416);
  });

  it('should make the storage answer with Content-Disposition: attachment on download URLs', async () => {
    const key = STORAGE_KEYS.original(randomUUID());
    await uploadTwoPartObject(key);

    const { url } = await storage.presignGetObject(key, {
      contentDisposition: 'attachment; filename="aula.mp4"',
    });
    const response = await fetch(url);
    const body = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="aula.mp4"',
    );
    expect(body.length).toBe(totalSize);
  });

  it('should list in-progress multipart uploads by prefix and drop aborted ones', async () => {
    const videoId = randomUUID();
    const key = STORAGE_KEYS.original(videoId);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const listed = await storage.listMultipartUploads(
      STORAGE_KEYS.videoPrefix(videoId),
    );
    expect(listed.map((upload) => upload.uploadId)).toContain(uploadId);

    // The sweeper lists by the shared `videos/` prefix, not by a full key.
    const listedByRootPrefix = await storage.listMultipartUploads('videos/');
    expect(listedByRootPrefix.map((upload) => upload.uploadId)).toContain(
      uploadId,
    );

    await storage.abortMultipartUpload(key, uploadId);
    const afterAbort = await storage.listMultipartUploads(
      STORAGE_KEYS.videoPrefix(videoId),
    );
    expect(afterAbort.map((upload) => upload.uploadId)).not.toContain(uploadId);
  });
});

import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import {
  AuthenticatedUser,
  createVideosE2eApp,
  registerConfirmedUser,
} from './support/videos-e2e';

const MIB = 1024 * 1024;
const PART_1_SIZE = 64 * MIB;
const PART_2_SIZE = MIB;

interface PartUrl {
  partNumber: number;
  url: string;
  expiresAt: string;
}

describe('videos-upload-parts', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let owner: AuthenticatedUser;
  let publicId: string;

  beforeAll(async () => {
    app = await createVideosE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
  });

  afterAll(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    owner = await registerConfirmedUser(app, 'owner@example.com');
    const started = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        fileName: 'aula.mp4',
        sizeBytes: PART_1_SIZE + PART_2_SIZE,
        contentType: 'video/mp4',
      })
      .expect(201);
    publicId = (started.body as { publicId: string }).publicId;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function abortOpenUploads(): Promise<void> {
    if (!dataSource?.isInitialized) return;
    const open = await videoRepository.find({
      where: { processing_status: 'uploading' },
    });
    for (const video of open) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.original_key, video.upload_id);
      }
    }
  }

  async function requestUrls(
    token: string,
    partNumbers: number[],
  ): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ partNumbers });
  }

  async function putPart(url: string, size: number): Promise<Response> {
    return fetch(url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(size, 0x61)),
    });
  }

  // 1. Envio e retomada

  test('emite-urls-que-aceitam-put-direto', async () => {
    const response = await requestUrls(owner.accessToken, [1, 2]);

    expect(response.status).toBe(200);
    const parts = (response.body as { parts: PartUrl[] }).parts;
    expect(parts.map((part) => part.partNumber)).toEqual([1, 2]);
    for (const part of parts) {
      expect(part.url).toEqual(expect.any(String));
      expect(new Date(part.expiresAt).toISOString()).toBe(part.expiresAt);
    }

    const put = await putPart(parts[0].url, PART_1_SIZE);
    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBeTruthy();
  }, 60000);

  test('retoma-reenviando-so-a-parte-faltante', async () => {
    const parts = (
      (await requestUrls(owner.accessToken, [1, 2])).body as {
        parts: PartUrl[];
      }
    ).parts;
    expect((await putPart(parts[0].url, PART_1_SIZE)).status).toBe(200);

    const afterFirst = await request(app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(afterFirst.body).toMatchObject({
      partSize: 67108864,
      partCount: 2,
      parts: [{ partNumber: 1, size: 67108864 }],
    });
    expect((afterFirst.body as { parts: unknown[] }).parts).toHaveLength(1);

    expect((await putPart(parts[1].url, PART_2_SIZE)).status).toBe(200);
    const afterSecond = await request(app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(
      (
        afterSecond.body as { parts: { partNumber: number; size: number }[] }
      ).parts.map((part) => [part.partNumber, part.size]),
    ).toEqual([
      [1, PART_1_SIZE],
      [2, PART_2_SIZE],
    ]);
  }, 60000);

  // 2. Regras de sessão e autorização

  test('rejeita-part-number-fora-do-intervalo', async () => {
    const response = await requestUrls(owner.accessToken, [3]);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ error: 'INVALID_PART_NUMBER' });
  });

  test('outro-canal-recebe-404', async () => {
    const stranger = await registerConfirmedUser(app, 'stranger@example.com');

    const post = await requestUrls(stranger.accessToken, [1]);
    expect(post.status).toBe(404);
    expect(post.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });

    const get = await request(app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${stranger.accessToken}`);
    expect(get.status).toBe(404);
    expect(get.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
  });

  test('sessao-expirada-recebe-409', async () => {
    await videoRepository.update(
      { public_id: publicId },
      { upload_expires_at: new Date(Date.now() - 60 * 1000) },
    );

    const post = await requestUrls(owner.accessToken, [1]);
    expect(post.status).toBe(409);
    expect(post.body).toMatchObject({ error: 'UPLOAD_SESSION_EXPIRED' });

    const get = await request(app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(get.status).toBe(409);
    expect(get.body).toMatchObject({ error: 'UPLOAD_SESSION_EXPIRED' });
  });
});

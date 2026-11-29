import { readFile } from 'fs/promises';
import { join } from 'path';
import { INestApplication } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { PG_BOSS, QUEUE_NAMES } from '../src/queue/queue.constants';
import { STORAGE_KEYS } from '../src/storage/storage-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import {
  AuthenticatedUser,
  createVideosE2eApp,
  registerConfirmedUser,
} from './support/videos-e2e';

const FIXTURE_PATH = join(
  __dirname,
  '..',
  'src',
  'worker',
  '__fixtures__',
  'sample.mp4',
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const READ_ROUTES = ['', '/stream', '/download', '/thumbnail'];

describe('videos-read', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let boss: PgBoss;
  let fixture: Buffer;
  let owner: AuthenticatedUser;
  let readyPublicId: string;

  beforeAll(async () => {
    app = await createVideosE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
    boss = app.get<PgBoss>(PG_BOSS);
    fixture = await readFile(FIXTURE_PATH);
  });

  afterAll(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    await boss.deleteAllJobs(QUEUE_NAMES.VIDEO_PROCESS);
    owner = await registerConfirmedUser(app, 'owner@example.com');
    readyPublicId = await uploadCompleted(fixture);
    await markReady(readyPublicId);
  });

  async function abortOpenUploads(): Promise<void> {
    if (!dataSource?.isInitialized) return;
    for (const video of await videoRepository.find({
      where: { processing_status: 'uploading' },
    })) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.original_key, video.upload_id);
      }
    }
  }

  async function startUpload(body: Buffer): Promise<string> {
    const started = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        fileName: 'aula.mp4',
        sizeBytes: body.length,
        contentType: 'video/mp4',
      })
      .expect(201);
    return (started.body as { publicId: string }).publicId;
  }

  /** POST /videos → single part → complete, through the public API. */
  async function uploadCompleted(body: Buffer): Promise<string> {
    const publicId = await startUpload(body);
    const urls = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ partNumbers: [1] })
      .expect(200);
    const [part] = (urls.body as { parts: { url: string }[] }).parts;
    const put = await fetch(part.url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(put.status).toBe(200);
    await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    return publicId;
  }

  /** Writes the processing result the worker would produce (TD-14). */
  async function markReady(publicId: string): Promise<void> {
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    const thumbnailKey = STORAGE_KEYS.thumbnail(video.id);
    await storage.putObject(thumbnailKey, JPEG, 'image/jpeg');
    await videoRepository.update(
      { id: video.id },
      {
        processing_status: 'ready',
        duration_seconds: 2,
        metadata: {
          formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
          bitRate: null,
          sizeBytes: fixture.length,
          streams: [],
        },
        thumbnail_key: thumbnailKey,
        processing_error: null,
      },
    );
  }

  function get(path: string, token?: string): request.Test {
    const req = request(app.getHttpServer()).get(path);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  // 1. Consulta e entrega de bytes do dono

  test('consulta-retorna-estado-e-resultado', async () => {
    const response = await get(
      `/videos/${readyPublicId}`,
      owner.accessToken,
    ).expect(200);

    expect(response.body).toMatchObject({
      publicId: readyPublicId,
      processingStatus: 'ready',
      durationSeconds: 2,
      hasThumbnail: true,
      processingError: null,
    });
  }, 60000);

  test('stream-redireciona-e-storage-atende-range', async () => {
    const response = await get(
      `/videos/${readyPublicId}/stream`,
      owner.accessToken,
    ).expect(302);
    const location = response.headers.location;
    expect(location).toEqual(expect.any(String));

    const partial = await fetch(location, {
      headers: { Range: 'bytes=0-1023' },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(
      `bytes 0-1023/${fixture.length}`,
    );
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(
      fixture.subarray(0, 1024),
    );

    const outOfRange = await fetch(location, {
      headers: { Range: `bytes=${fixture.length + 100}-` },
    });
    expect(outOfRange.status).toBe(416);
  }, 60000);

  test('download-traz-attachment-e-arquivo-identico', async () => {
    const response = await get(
      `/videos/${readyPublicId}/download`,
      owner.accessToken,
    ).expect(302);

    const file = await fetch(response.headers.location);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(fixture);
  }, 60000);

  // 2. Disponibilidade por estado e autorização

  test('stream-antes-do-original-retorna-409', async () => {
    const uploadingPublicId = await startUpload(fixture);

    const response = await get(
      `/videos/${uploadingPublicId}/stream`,
      owner.accessToken,
    ).expect(409);

    expect(response.body).toMatchObject({ error: 'VIDEO_NOT_AVAILABLE' });
  }, 60000);

  test('thumbnail-antes-de-ready-retorna-409', async () => {
    // Bytes that are not a video: if the live video-worker picks the job, the
    // video can only move to `failed`, never to `ready`.
    const notReadyPublicId = await uploadCompleted(Buffer.alloc(2048, 0x61));

    const response = await get(
      `/videos/${notReadyPublicId}/thumbnail`,
      owner.accessToken,
    ).expect(409);

    expect(response.body).toMatchObject({ error: 'VIDEO_NOT_READY' });
  }, 60000);

  test('outro-canal-recebe-404-e-anonimo-401', async () => {
    const stranger = await registerConfirmedUser(app, 'stranger@example.com');

    for (const route of READ_ROUTES) {
      const response = await get(
        `/videos/${readyPublicId}${route}`,
        stranger.accessToken,
      ).expect(404);
      expect(response.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    }
    for (const route of READ_ROUTES) {
      await get(`/videos/${readyPublicId}${route}`).expect(401);
    }
  }, 60000);
});

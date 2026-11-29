import { INestApplication } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { PG_BOSS, QUEUE_NAMES } from '../src/queue/queue.constants';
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

describe('videos-upload-complete', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let boss: PgBoss;
  let owner: AuthenticatedUser;
  let publicId: string;
  let partUrls: string[];

  beforeAll(async () => {
    app = await createVideosE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
    boss = app.get<PgBoss>(PG_BOSS);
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
    const urls = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ partNumbers: [1, 2] })
      .expect(200);
    partUrls = (urls.body as { parts: { url: string }[] }).parts.map(
      (part) => part.url,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

  async function putPart(index: number, size: number): Promise<void> {
    const response = await fetch(partUrls[index], {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(size, 0x61)),
    });
    expect(response.status).toBe(200);
  }

  function complete(token: string): request.Test {
    return request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`);
  }

  async function videoRow(): Promise<Video> {
    return videoRepository.findOneByOrFail({ public_id: publicId });
  }

  async function jobCount(): Promise<number> {
    const video = await videoRow();
    return (await boss.findJobs(QUEUE_NAMES.VIDEO_PROCESS, { key: video.id }))
      .length;
  }

  // 1. Conclusão e enfileiramento

  test('conclui-e-enfileira-um-job', async () => {
    await putPart(0, PART_1_SIZE);
    await putPart(1, PART_2_SIZE);

    const response = await complete(owner.accessToken).expect(200);

    expect(response.body).toMatchObject({ processingStatus: 'queued' });
    const row = await videoRow();
    // The live video-worker (Compose) may already have claimed the job, so the
    // row can be past `queued`; the contract is that it left `uploading`.
    expect(row.processing_status).not.toBe('uploading');
    expect(row.upload_id).toBeNull();
    const jobs = await boss.findJobs(QUEUE_NAMES.VIDEO_PROCESS, {
      key: row.id,
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ videoId: row.id });
  }, 60000);

  test('repeticao-nao-cria-segundo-job', async () => {
    await putPart(0, PART_1_SIZE);
    await putPart(1, PART_2_SIZE);

    const first = await complete(owner.accessToken).expect(200);
    expect(first.body).toMatchObject({ processingStatus: 'queued' });
    const second = await complete(owner.accessToken).expect(200);

    expect(second.body).toMatchObject({
      publicId,
      processingStatus: (await videoRow()).processing_status,
    });
    await expect(jobCount()).resolves.toBe(1);
  }, 60000);

  // 2. Validação de partes, autorização e sessão

  test('parte-faltando-retorna-422', async () => {
    await putPart(0, PART_1_SIZE);

    const response = await complete(owner.accessToken).expect(422);

    expect(response.body).toMatchObject({ error: 'UPLOAD_INCOMPLETE' });
    expect((await videoRow()).processing_status).toBe('uploading');
    await expect(jobCount()).resolves.toBe(0);
  }, 60000);

  test('soma-diferente-do-declarado-retorna-422', async () => {
    await putPart(0, PART_1_SIZE);
    await putPart(1, 2 * MIB);

    const response = await complete(owner.accessToken).expect(422);

    expect(response.body).toMatchObject({ error: 'UPLOAD_INCOMPLETE' });
    await expect(jobCount()).resolves.toBe(0);
  }, 60000);

  test('outro-canal-recebe-404', async () => {
    const stranger = await registerConfirmedUser(app, 'stranger@example.com');

    const response = await complete(stranger.accessToken).expect(404);

    expect(response.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    expect((await videoRow()).processing_status).toBe('uploading');
    await expect(jobCount()).resolves.toBe(0);
  });

  test('sessao-expirada-recebe-409', async () => {
    const row = await videoRow();
    await storage.abortMultipartUpload(row.original_key, row.upload_id!);
    await videoRepository.update(
      { id: row.id },
      { processing_status: 'upload_expired', upload_id: null },
    );

    const response = await complete(owner.accessToken).expect(409);

    expect(response.body).toMatchObject({ error: 'UPLOAD_SESSION_EXPIRED' });
  });
});

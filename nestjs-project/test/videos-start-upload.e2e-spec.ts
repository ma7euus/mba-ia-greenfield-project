import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import {
  AuthenticatedUser,
  createVideosE2eApp,
  registerConfirmedUser,
} from './support/videos-e2e';

describe('videos-start-upload', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let owner: AuthenticatedUser;

  const validBody = {
    fileName: 'aula.mp4',
    sizeBytes: 104857600,
    contentType: 'video/mp4',
  };

  beforeAll(async () => {
    app = await createVideosE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await registerConfirmedUser(app, 'owner@example.com');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // 1. Início do upload

  test('cria-rascunho-com-sessao', async () => {
    const response = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send(validBody)
      .expect(201);

    const body = response.body as Record<string, unknown>;
    expect(body).toMatchObject({
      title: 'aula',
      status: 'draft',
      processingStatus: 'uploading',
      sizeBytes: 104857600,
      partSize: 67108864,
      partCount: 2,
    });
    expect(body.publicId).toEqual(expect.stringMatching(/^[\w-]{11}$/));
    expect(new Date(body.uploadExpiresAt as string).toISOString()).toBe(
      body.uploadExpiresAt,
    );

    const row = await videoRepository.findOneByOrFail({
      public_id: body.publicId as string,
    });
    expect(row.channel_id).toBe(owner.channelId);
    expect(row.processing_status).toBe('uploading');
    expect(row.upload_id).not.toBeNull();
  });

  test('dois-uploads-mesmo-nome-geram-publicids-distintos', async () => {
    const body = { ...validBody, sizeBytes: 1048576 };

    const first = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send(body)
      .expect(201);
    const second = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send(body)
      .expect(201);

    expect((first.body as { publicId: string }).publicId).not.toBe(
      (second.body as { publicId: string }).publicId,
    );
    await expect(
      videoRepository.countBy({ channel_id: owner.channelId }),
    ).resolves.toBe(2);
  });

  // 2. Validação e autenticação

  test('rejeita-tamanho-acima-do-limite', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ ...validBody, sizeBytes: 10737418241 })
      .expect(400);

    await expect(videoRepository.count()).resolves.toBe(0);
  });

  test('rejeita-content-type-que-nao-e-video', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ ...validBody, contentType: 'image/png' })
      .expect(400);

    await expect(videoRepository.count()).resolves.toBe(0);
  });

  test('exige-autenticacao', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .send(validBody)
      .expect(401);

    await expect(videoRepository.count()).resolves.toBe(0);
  });
});

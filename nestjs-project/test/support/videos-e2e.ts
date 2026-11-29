import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { Channel } from '../../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { MailService } from '../../src/mail/mail.service';
import { captureMailToken } from '../../src/test/capture-mail-token';

export interface AuthenticatedUser {
  email: string;
  accessToken: string;
  userId: string;
  channelId: string;
}

/**
 * Boots the real AppModule (Postgres, MinIO and pg-boss from Compose) with the
 * global pipes and filters of main.ts. Jest runs inside the Compose network,
 * so the public storage endpoint is pointed at the internal service name; the
 * host-side reachability of public URLs is checked in SI-03.12.
 */
export async function createVideosE2eApp(): Promise<INestApplication<App>> {
  process.env.S3_PUBLIC_ENDPOINT = process.env.S3_INTERNAL_ENDPOINT;
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();
  return app;
}

/** Signup → e-mail confirmation (token captured from MailService) → login. */
export async function registerConfirmedUser(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<AuthenticatedUser> {
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  const readToken = captureMailToken(
    app.get(MailService),
    'sendConfirmationEmail',
  );
  const registered = await request(app.getHttpServer())
    .post('/auth/register')
    .send({ email, password })
    .expect(201);
  await request(app.getHttpServer())
    .get('/auth/confirm-email')
    .query({ token: readToken() })
    .expect(204);
  const login = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);

  const userId = (registered.body as { id: string }).id;
  const channel = await app
    .get(DataSource)
    .getRepository(Channel)
    .findOneByOrFail({ user_id: userId });

  return {
    email,
    accessToken: (login.body as { access_token: string }).access_token,
    userId,
    channelId: channel.id,
  };
}

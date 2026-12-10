import 'reflect-metadata';

import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import cookieParser from 'cookie-parser';

import { AuthHttpModule } from './auth-http.module.js';
import { PrismaService } from '../../prisma.service.js';
import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { authNoStoreMiddleware } from './auth-no-store.middleware.js';
import { createHttpCorsOptions } from './http-cors.config.js';
import { createAuthJsonRoutesMiddleware } from '../validation/auth-json-routes.middleware.js';
import { EmailVerificationConsumptionService } from '../token/email-verification-consumption.service.js';
import {
  ResendVerificationWorkflowService,
  RESEND_VERIFICATION_RESPONSE,
} from '../workflow/resend-verification-workflow.service.js';

const BASE = '/api/v1/auth';
const ORIGIN = 'http://localhost:4200';
const TOKEN = 'A'.repeat(43);
const EMAIL = 'synthetic@example.com';

const endpoints = [
  {
    route: 'verify-email',
    body: { token: TOKEN },
    limit: 30,
  },
  {
    route: 'resend-verification',
    body: { email: EMAIL },
    limit: 15,
  },
] as const;

describe('Email authentication HTTP integration', () => {
  let app: INestApplication | undefined;

  const verification = {
    consume: vi.fn(),
  };

  const resend = {
    resend: vi.fn(),
  };

  const prisma = {
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    verification.consume.mockResolvedValue({
      verified: true,
      privateToken: TOKEN,
    });

    resend.resend.mockResolvedValue({
      ...RESEND_VERIFICATION_RESPONSE,
      privateEmail: EMAIL,
    });

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: ORIGIN,
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AuthHttpModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(EmailVerificationConsumptionService)
      .useValue(verification)
      .overrideProvider(ResendVerificationWorkflowService)
      .useValue(resend)
      .compile();

    app = moduleRef.createNestApplication({
      logger: false,
    });

    app.setGlobalPrefix('api/v1');
    app.use(authNoStoreMiddleware);
    app.enableCors(createHttpCorsOptions(config));
    app.use(cookieParser());
    app.use(createAuthJsonRoutesMiddleware());

    await app.init();
  });

  afterEach(async () => {
    try {
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      await app?.close();
      app = undefined;
    }
  });

  function post(route: string) {
    return request(app!.getHttpServer())
      .post(`${BASE}/${route}`)
      .set('Origin', ORIGIN);
  }

  function assertNoCredentials(response: {
    headers: Record<string, unknown>;
  }) {
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  }

  function assertNoWorkflow() {
    expect(verification.consume).not.toHaveBeenCalled();
    expect(resend.resend).not.toHaveBeenCalled();
  }

  it('verifies an email without returning credentials', async () => {
    const response = await post('verify-email')
      .send({ token: TOKEN })
      .expect(200);

    expect(response.body).toEqual({ verified: true });
    expect(verification.consume).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(resend.resend).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it('returns only the generic resend response', async () => {
    const response = await post('resend-verification')
      .send({ email: EMAIL })
      .expect(200);

    expect(response.body).toEqual(RESEND_VERIFICATION_RESPONSE);
    expect(resend.resend).toHaveBeenCalledExactlyOnceWith(EMAIL);
    expect(verification.consume).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it.each([
    {},
    { token: '' },
    { token: 123 },
    { token: null },
    { token: 'A'.repeat(42) + 'B' },
    { token: TOKEN + '=' },
    { token: TOKEN, userId: 'untrusted' },
    { token: TOKEN, email: EMAIL },
  ])('rejects invalid verification body %#', async body => {
    const response = await post('verify-email')
      .send(body)
      .expect(400);

    assertNoWorkflow();
    assertNoCredentials(response);
  });

  it.each([
    {},
    { email: '' },
    { email: 123 },
    { email: null },
    { email: 'invalid-email' },
    { email: EMAIL, userId: 'untrusted' },
    { email: EMAIL, token: TOKEN },
  ])('rejects invalid resend body %#', async body => {
    const response = await post('resend-verification')
      .send(body)
      .expect(400);

    assertNoWorkflow();
    assertNoCredentials(response);
  });

  describe.each(endpoints)('$route security', endpoint => {
    it.each([
      'https://untrusted.example',
      'http://localhost:4201',
      'null',
    ])('rejects untrusted origin %s', async origin => {
      const response = await request(app!.getHttpServer())
        .post(`${BASE}/${endpoint.route}`)
        .set('Origin', origin)
        .send(endpoint.body)
        .expect(403);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('rejects missing origin', async () => {
      const response = await request(app!.getHttpServer())
        .post(`${BASE}/${endpoint.route}`)
        .send(endpoint.body)
        .expect(403);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('rejects malformed JSON', async () => {
      const response = await post(endpoint.route)
        .set('Content-Type', 'application/json')
        .send('{"broken":')
        .expect(400);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('rejects duplicate JSON keys', async () => {
      const key = Object.keys(endpoint.body)[0];
      const value = Object.values(endpoint.body)[0];

      const response = await post(endpoint.route)
        .set('Content-Type', 'application/json')
        .send(`{"${key}":"${value}","${key}":"${value}"}`)
        .expect(400);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('rejects unsupported content type', async () => {
      const response = await post(endpoint.route)
        .set('Content-Type', 'text/plain')
        .send(JSON.stringify(endpoint.body))
        .expect(415);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('does not perform mutations through GET', async () => {
      const response = await request(app!.getHttpServer())
        .get(`${BASE}/${endpoint.route}`)
        .set('Origin', ORIGIN)
        .expect(404);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('does not modify existing cookies', async () => {
      const response = await post(endpoint.route)
        .set('Cookie', 'synthetic_preference=one')
        .send(endpoint.body)
        .expect(200);

      assertNoCredentials(response);
    });

    it('enforces the exact IP request limit', async () => {
      for (let index = 0; index < endpoint.limit; index++) {
        await post(endpoint.route)
          .send(endpoint.body)
          .expect(200);
      }

      const response = await post(endpoint.route)
        .send(endpoint.body)
        .expect(429);

      const workflow = endpoint.route === 'verify-email'
        ? verification.consume
        : resend.resend;

      expect(workflow).toHaveBeenCalledTimes(endpoint.limit);
      assertNoCredentials(response);
    });
  });

  it.each([400, 429, 503])(
    'preserves sanitized verification failure status %s',
    async status => {
      const error = status === 400
        ? new BadRequestException('Invalid or expired authentication token.')
        : status === 503
          ? new ServiceUnavailableException(
              'Authentication temporarily unavailable. Please try again.',
            )
          : new HttpException('Too many authentication requests.', 429);

      verification.consume.mockRejectedValueOnce(error);

      const response = await post('verify-email')
        .send({ token: TOKEN })
        .expect(status);

      expect(response.text).not.toContain(TOKEN);
      assertNoCredentials(response);
    },
  );

  it('rejects an unexpected verification result', async () => {
    verification.consume.mockResolvedValueOnce({
      verified: false,
      privateToken: TOKEN,
    });

    const response = await post('verify-email')
      .send({ token: TOKEN })
      .expect(503);

    expect(response.text).not.toContain(TOKEN);
    assertNoCredentials(response);
  });
});

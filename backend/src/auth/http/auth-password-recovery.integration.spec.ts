import { AuthEmailRequestQueueService } from '../workflow/auth-email-request-queue.service.js';
import 'reflect-metadata';

import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import cookieParser from 'cookie-parser';

import { AuthHttpModule } from './auth-http.module.js';
import { PrismaService } from '../../prisma.service.js';
import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { authNoStoreMiddleware } from './auth-no-store.middleware.js';
import { createHttpCorsOptions } from './http-cors.config.js';
import {
  createAuthJsonRoutesMiddleware,
  requiresStrictAuthJson,
} from '../validation/auth-json-routes.middleware.js';
import { ForgotPasswordWorkflowService } from '../workflow/forgot-password-workflow.service.js';
import { PasswordResetConsumptionService } from '../token/password-reset-consumption.service.js';

const BASE = '/api/v1/auth';
const ORIGIN = 'http://localhost:4200';
const EMAIL = 'synthetic@example.com';
const TOKEN = 'A'.repeat(43);
const PASSWORD = 'SyntheticPassword123!';
const FORGOT_BODY = { email: EMAIL };
const RESET_BODY = {
  token: TOKEN,
  password: PASSWORD,
  confirmPassword: PASSWORD,
};
const GENERIC_RESPONSE = {
  message:
    'If an eligible account exists, a password reset email will be sent.',
};

const endpoints = [
  {
    route: 'forgot-password',
    body: FORGOT_BODY,
    limit: 15,
  },
  {
    route: 'reset-password',
    body: RESET_BODY,
    limit: 20,
  },
] as const;

describe('Password recovery HTTP integration', () => {
  let app: INestApplication | undefined;
  let queue: AuthEmailRequestQueueService;

  const forgot = { request: vi.fn() };
  const reset = { consume: vi.fn() };

  const prisma = {
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    forgot.request.mockResolvedValue({
      ...GENERIC_RESPONSE,
      privateEmail: EMAIL,
      privateToken: TOKEN,
    });

    reset.consume.mockResolvedValue({
      reset: true,
      accessToken: 'synthetic-access',
      refreshToken: 'synthetic-refresh',
      password: PASSWORD,
      token: TOKEN,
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
      .overrideProvider(ForgotPasswordWorkflowService)
      .useValue(forgot)
      .overrideProvider(PasswordResetConsumptionService)
      .useValue(reset)
      .compile();

    queue = moduleRef.get(AuthEmailRequestQueueService);
    vi.spyOn(queue, 'enqueue');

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

  function assertNoWorkflow() {
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(forgot.request).not.toHaveBeenCalled();
    expect(reset.consume).not.toHaveBeenCalled();
  }

  function assertNoCredentials(response: {
    headers: Record<string, unknown>;
    text: string;
  }) {
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();

    for (const secret of [
      TOKEN,
      PASSWORD,
      EMAIL,
      'synthetic-access',
      'synthetic-refresh',
    ]) {
      expect(response.text).not.toContain(secret);
    }
  }

  it('returns only the generic forgot-password response', async () => {
    const response = await post('forgot-password')
      .send(FORGOT_BODY)
      .expect(200);

    expect(response.body).toEqual(GENERIC_RESPONSE);
    expect(queue.enqueue).toHaveBeenCalledExactlyOnceWith(
      'FORGOT_PASSWORD',
      EMAIL,
    );
    await vi.waitFor(() => {
      expect(forgot.request).toHaveBeenCalledExactlyOnceWith(EMAIL);
    });
    expect(reset.consume).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it('returns only reset confirmation without auto-login', async () => {
    const response = await post('reset-password').send(RESET_BODY).expect(200);

    expect(response.body).toEqual({ reset: true });
    expect(reset.consume).toHaveBeenCalledExactlyOnceWith(
      TOKEN,
      PASSWORD,
      PASSWORD,
    );
    expect(forgot.request).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it.each([
    undefined,
    null,
    { kind: 'SENT' },
    { kind: 'NOT_ELIGIBLE' },
    { kind: 'COOLDOWN' },
    { kind: 'DELIVERY_FAILED' },
    { message: 'Account exists', email: EMAIL, token: TOKEN },
  ])('does not expose forgot-password outcome %#', async (outcome) => {
    forgot.request.mockResolvedValueOnce(outcome);

    const response = await post('forgot-password')
      .send(FORGOT_BODY)
      .expect(200);

    expect(response.body).toEqual(GENERIC_RESPONSE);
    assertNoCredentials(response);
  });

  it('returns HTTP success before background delivery completes', async () => {
    let release!: (value: unknown) => void;
    let completed = false;

    forgot.request.mockImplementationOnce(
      () =>
        new Promise<unknown>((resolve) => {
          release = (value) => {
            completed = true;
            resolve(value);
          };
        }),
    );

    try {
      const response = await post('forgot-password')
        .send(FORGOT_BODY)
        .timeout({ response: 1500, deadline: 3000 })
        .expect(200);

      expect(response.body).toEqual(GENERIC_RESPONSE);
      assertNoCredentials(response);

      await vi.waitFor(() => {
        expect(forgot.request).toHaveBeenCalledExactlyOnceWith(EMAIL);
      });

      expect(completed).toBe(false);
    } finally {
      release?.(GENERIC_RESPONSE);
    }
  });

  it('returns the identical HTTP response when admission is unavailable', async () => {
    vi.mocked(queue.enqueue).mockReturnValueOnce(false);

    const response = await post('forgot-password')
      .send(FORGOT_BODY)
      .expect(200);

    expect(response.body).toEqual(GENERIC_RESPONSE);
    expect(forgot.request).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it('does not expose unexpected admission exceptions', async () => {
    vi.mocked(queue.enqueue).mockImplementationOnce(() => {
      throw new Error('synthetic private admission error');
    });

    const response = await post('forgot-password')
      .send(FORGOT_BODY)
      .expect(200);

    expect(response.body).toEqual(GENERIC_RESPONSE);
    expect(response.text).not.toContain('synthetic private');
    expect(forgot.request).not.toHaveBeenCalled();
    assertNoCredentials(response);
  });

  it('isolates asynchronous workflow rejection from HTTP success', async () => {
    forgot.request.mockRejectedValueOnce(
      new Error('synthetic private background failure'),
    );

    const response = await post('forgot-password')
      .send(FORGOT_BODY)
      .expect(200);

    expect(response.body).toEqual(GENERIC_RESPONSE);
    expect(response.text).not.toContain('synthetic private');
    assertNoCredentials(response);

    await vi.waitFor(() => {
      expect(forgot.request).toHaveBeenCalledTimes(1);
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(forgot.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    {},
    { email: '' },
    { email: null },
    { email: 123 },
    { email: 'invalid-email' },
    { email: EMAIL, userId: 'untrusted' },
    { email: EMAIL, token: TOKEN },
    { email: EMAIL, password: PASSWORD },
  ])('rejects invalid forgot-password body %#', async (body) => {
    const response = await post('forgot-password').send(body).expect(400);

    assertNoWorkflow();
    assertNoCredentials(response);
  });

  it.each([
    {},
    { token: TOKEN },
    { ...RESET_BODY, token: null },
    { ...RESET_BODY, token: TOKEN + '=' },
    { ...RESET_BODY, token: 'A'.repeat(42) + 'B' },
    { ...RESET_BODY, password: 'short' },
    { ...RESET_BODY, password: 123 },
    { ...RESET_BODY, confirmPassword: null },
    { ...RESET_BODY, confirmPassword: 'DifferentPassword123!' },
    { ...RESET_BODY, userId: 'untrusted' },
    { ...RESET_BODY, email: EMAIL },
    { ...RESET_BODY, accessToken: 'synthetic-access' },
  ])('rejects invalid reset-password body %#', async (body) => {
    const response = await post('reset-password').send(body).expect(400);

    assertNoWorkflow();
    assertNoCredentials(response);
  });

  describe.each(endpoints)('$route security', (endpoint) => {
    it.each(['https://untrusted.example', 'http://localhost:4201', 'null'])(
      'rejects untrusted origin %s',
      async (origin) => {
        const response = await request(app!.getHttpServer())
          .post(`${BASE}/${endpoint.route}`)
          .set('Origin', origin)
          .send(endpoint.body)
          .expect(403);

        assertNoWorkflow();
        assertNoCredentials(response);
      },
    );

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
      const raw = JSON.stringify(endpoint.body);
      const duplicate =
        raw.slice(0, -1) +
        ',' +
        JSON.stringify(key) +
        ':' +
        JSON.stringify(value) +
        '}';

      const response = await post(endpoint.route)
        .set('Content-Type', 'application/json')
        .send(duplicate)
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

    it('rejects form submissions', async () => {
      const response = await post(endpoint.route)
        .type('form')
        .send(endpoint.body)
        .expect(415);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('rejects oversized JSON bodies', async () => {
      const response = await post(endpoint.route)
        .send({ ...endpoint.body, extra: 'x'.repeat(17000) })
        .expect(413);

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

    it('preserves trusted CORS preflight', async () => {
      const response = await request(app!.getHttpServer())
        .options(`${BASE}/${endpoint.route}`)
        .set('Origin', ORIGIN)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type')
        .expect(204);

      expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);

      assertNoWorkflow();
    });

    it.each([
      (route: string) => route.toUpperCase(),
      (route: string) => route + '/',
      (route: string) => route + '?source=test',
    ])('preserves strict parsing on route variants %#', async (variant) => {
      const response = await post(variant(endpoint.route))
        .set('Content-Type', 'application/json')
        .send('{"probe":1,"probe":2}')
        .expect(400);

      assertNoWorkflow();
      assertNoCredentials(response);
    });

    it('enforces the exact IP request limit', async () => {
      for (let index = 0; index < endpoint.limit; index++) {
        await post(endpoint.route).send(endpoint.body).expect(200);
      }

      const response = await post(endpoint.route)
        .send(endpoint.body)
        .expect(429);

      const workflow =
        endpoint.route === 'forgot-password' ? forgot.request : reset.consume;

      if (endpoint.route === 'forgot-password') {
        expect(queue.enqueue).toHaveBeenCalledTimes(endpoint.limit);
      }
      await vi.waitFor(() => {
        expect(workflow).toHaveBeenCalledTimes(endpoint.limit);
      });
      assertNoCredentials(response);
    });
  });

  it.each([400, 429, 503])(
    'preserves sanitized reset failure status %s',
    async (status) => {
      const error =
        status === 400
          ? new BadRequestException('Invalid or expired authentication token.')
          : status === 503
            ? new ServiceUnavailableException(
                'Authentication temporarily unavailable. Please try again.',
              )
            : new HttpException('Too many authentication requests.', 429);

      reset.consume.mockRejectedValueOnce(error);

      const response = await post('reset-password')
        .send(RESET_BODY)
        .expect(status);

      assertNoCredentials(response);
    },
  );

  it.each([
    undefined,
    null,
    {},
    { reset: false },
    { reset: 1 },
    { reset: 'true' },
  ])('fails closed on invalid reset outcome %#', async (outcome) => {
    reset.consume.mockResolvedValueOnce(outcome);

    const response = await post('reset-password').send(RESET_BODY).expect(503);

    assertNoCredentials(response);
  });

  it('keeps the two IP rate-limit buckets independent', async () => {
    for (let index = 0; index < 15; index++) {
      await post('forgot-password').send(FORGOT_BODY).expect(200);
    }

    await post('forgot-password').send(FORGOT_BODY).expect(429);

    const response = await post('reset-password').send(RESET_BODY).expect(200);

    await vi.waitFor(() => {
      expect(forgot.request).toHaveBeenCalledTimes(15);
    });
    expect(reset.consume).toHaveBeenCalledTimes(1);
    assertNoCredentials(response);
  });
});

describe.each(['forgot-password', 'reset-password'])(
  'Password recovery JSON route policy: %s',
  (route) => {
    const path = `/api/v1/auth/${route}`;

    it.each(['', '/', '//'])('protects POST with suffix %s', (suffix) => {
      expect(requiresStrictAuthJson('POST', path + suffix)).toBe(true);

      expect(
        requiresStrictAuthJson('POST', (path + suffix).toUpperCase()),
      ).toBe(true);
    });

    it.each(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])(
      'does not select %s',
      (method) => {
        expect(requiresStrictAuthJson(method, path)).toBe(false);
      },
    );

    it.each(['-extra', '/extra'])(
      'does not select unrelated suffix %s',
      (suffix) => {
        expect(requiresStrictAuthJson('POST', path + suffix)).toBe(false);
      },
    );

    it('does not select alternate encoded or doubled routes', () => {
      expect(requiresStrictAuthJson('POST', `/api/v1/auth//${route}`)).toBe(
        false,
      );

      const encoded = '%' + route.charCodeAt(0).toString(16) + route.slice(1);

      expect(requiresStrictAuthJson('POST', `/api/v1/auth/${encoded}`)).toBe(
        false,
      );
    });
  },
);

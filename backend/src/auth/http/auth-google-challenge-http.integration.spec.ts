import 'reflect-metadata';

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
import {
  createAuthJsonRoutesMiddleware,
} from '../validation/auth-json-routes.middleware.js';
import {
  GoogleChallengeIssuanceService,
} from '../google/google-challenge-issuance.service.js';

const ROUTE = '/api/v1/auth/google/challenge';
const ORIGIN = 'http://localhost:4200';
const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');
const COOKIE = 'cricket_auction_google_binding';

describe('Successful Google challenge HTTP integration', () => {
  let app: INestApplication | undefined;
  let expiresAt: string;

  const issue = vi.fn();

  const forbidden = vi.fn(() => {
    throw new Error('Unexpected database operation');
  });

  const prisma = new Proxy(
    {
      onModuleInit: async () => undefined,
      onApplicationShutdown: async () => undefined,
      $connect: forbidden,
      $disconnect: forbidden,
      $transaction: forbidden,
      $queryRaw: forbidden,
      $executeRaw: forbidden,
    },
    {
      get(target, property, receiver) {
        if (Reflect.has(target, property)) {
          return Reflect.get(target, property, receiver);
        }

        if (
          typeof property === 'symbol' ||
          [
            'then',
            'constructor',
            'onModuleDestroy',
            'onApplicationBootstrap',
            'beforeApplicationShutdown',
          ].includes(String(property))
        ) {
          return undefined;
        }

        return new Proxy(forbidden, {
          get: () => forbidden,
        });
      },
    },
  );

  beforeEach(async () => {
    vi.resetAllMocks();

    forbidden.mockImplementation(() => {
      throw new Error('Unexpected database operation');
    });

    expiresAt = new Date(Date.now() + 300000).toISOString();

    issue.mockImplementation(async () => ({
      nonce: NONCE,
      browserBinding: BINDING,
      expiresAt,
      timing: {
        remainingMs: 300000,
        observedAtMs: performance.now(),
      },
    }));

    const parsed = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: ORIGIN,
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
    });

    const config = Object.freeze({
      ...parsed,
      google: Object.freeze({
        clientId: 'synthetic-client.apps.googleusercontent.com',
      }),
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AuthHttpModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(GoogleChallengeIssuanceService)
      .useValue({ issue })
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
      expect(forbidden).not.toHaveBeenCalled();
    } finally {
      await app?.close();
      app = undefined;
    }
  });

  function post(path = ROUTE) {
    return request(app!.getHttpServer())
      .post(path)
      .set('Origin', ORIGIN);
  }

  it('returns exactly the public nonce and expiry', async () => {
    const response = await post().send({}).expect(200);

    expect(response.body).toEqual({
      nonce: NONCE,
      expiresAt,
    });
    expect(response.text).not.toContain(BINDING);
    expect(issue).toHaveBeenCalledExactlyOnceWith();
  });

  it('issues only the browser-binding cookie', async () => {
    const response = await post().send({}).expect(200);
    const cookies = response.headers['set-cookie'] as
      unknown as string[];

    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain(`${COOKIE}=${BINDING}`);
    expect(cookies[0]).not.toContain(NONCE);
    expect(cookies[0]).not.toContain('refresh');
  });

  it('uses the approved cookie security attributes', async () => {
    const response = await post().send({}).expect(200);
    const cookies = response.headers['set-cookie'] as
      unknown as string[];
    const cookie = cookies[0];

    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/v1/auth/google;');
    expect(cookie).not.toMatch(/;\s*Domain=/i);
    expect(cookie).not.toMatch(/;\s*Secure(?:;|$)/i);
  });

  it('bounds the browser cookie lifetime to five minutes', async () => {
    const response = await post().send({}).expect(200);
    const cookies = response.headers['set-cookie'] as
      unknown as string[];
    const match = cookies[0].match(/Max-Age=(\d+)/);

    expect(match).not.toBeNull();
    const seconds = Number(match![1]);

    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(300);
  });

  it('returns no-store and trusted credentialed CORS', async () => {
    const response = await post().send({}).expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(
      response.headers['access-control-allow-origin'],
    ).toBe(ORIGIN);
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBe('true');
  });

  it('rejects unexpected query parameters before issuance', async () => {
    const response = await post(`${ROUTE}?redirect=invalid`)
      .send({})
      .expect(400);

    expect(issue).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rejects authorization headers before issuance', async () => {
    const response = await post()
      .set('Authorization', 'Bearer synthetic-token')
      .send({})
      .expect(400);

    expect(issue).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('sanitizes challenge issuance failures', async () => {
    issue.mockRejectedValueOnce(
      new Error('private-internal-error'),
    );

    const response = await post().send({}).expect(503);

    expect(response.text).not.toContain('private-internal-error');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects identical nonce and browser binding', async () => {
    issue.mockResolvedValueOnce({
      nonce: NONCE,
      browserBinding: NONCE,
      expiresAt,
      timing: {
        remainingMs: 300000,
        observedAtMs: performance.now(),
      },
    });

    const response = await post().send({}).expect(503);

    expect(response.text).not.toContain(NONCE);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('does not expose a challenge after cookie timing failure', async () => {
    issue.mockResolvedValueOnce({
      nonce: NONCE,
      browserBinding: BINDING,
      expiresAt,
      timing: {
        remainingMs: 0,
        observedAtMs: performance.now(),
      },
    });

    const response = await post().send({}).expect(503);

    expect(response.text).not.toContain(NONCE);
    expect(response.text).not.toContain(BINDING);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});

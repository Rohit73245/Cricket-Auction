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

const BASE = '/api/v1/auth/google';
const ORIGIN = 'http://localhost:4200';
const NONCE = Buffer.alloc(32, 1).toString('base64url');
const TOKEN = Buffer.alloc(32, 2).toString('base64url');

const routes = [
  {
    route: 'challenge',
    body: {},
  },
  {
    route: 'login',
    body: {
      credential: 'aaa.bbb.ccc',
      nonce: NONCE,
    },
  },
  {
    route: 'enrollment',
    body: {
      token: TOKEN,
      fullName: 'Synthetic Player',
      username: 'synthetic_player',
    },
  },
] as const;

describe('Google authentication HTTP security integration', () => {
  let app: INestApplication | undefined;

  const forbiddenDatabaseOperation = vi.fn(() => {
    throw new Error('Unexpected database operation');
  });

  const prisma = new Proxy(
    {
      onModuleInit: async () => undefined,
      onApplicationShutdown: async () => undefined,
      $connect: forbiddenDatabaseOperation,
      $disconnect: forbiddenDatabaseOperation,
      $transaction: forbiddenDatabaseOperation,
      $queryRaw: forbiddenDatabaseOperation,
      $executeRaw: forbiddenDatabaseOperation,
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

        return new Proxy(forbiddenDatabaseOperation, {
          get: () => forbiddenDatabaseOperation,
        });
      },
    },
  );

  beforeEach(async () => {
    vi.clearAllMocks();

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
      expect(forbiddenDatabaseOperation).not.toHaveBeenCalled();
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

  function assertSafeError(response: {
    headers: Record<string, unknown>;
    text: string;
  }) {
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text).not.toContain(NONCE);
    expect(response.text).not.toContain(TOKEN);
    expect(response.text).not.toContain('aaa.bbb.ccc');
  }

  describe.each(routes)('$route endpoint', ({ route, body }) => {
    it('rejects an untrusted origin', async () => {
      const response = await post(route)
        .set('Origin', 'https://evil.example.com')
        .send(body)
        .expect(403);

      assertSafeError(response);
      expect(
        response.headers['access-control-allow-origin'],
      ).toBeUndefined();
    });

    it('rejects a missing origin', async () => {
      const response = await request(app!.getHttpServer())
        .post(`${BASE}/${route}`)
        .send(body)
        .expect(403);

      assertSafeError(response);
    });

    it('rejects malformed JSON', async () => {
      const response = await post(route)
        .set('Content-Type', 'application/json')
        .send('{"broken":')
        .expect(400);

      assertSafeError(response);
    });

    it('rejects duplicate JSON keys', async () => {
      const response = await post(route)
        .set('Content-Type', 'application/json')
        .send('{"duplicate":"one","duplicate":"two"}')
        .expect(400);

      assertSafeError(response);
    });

    it('rejects unexpected body fields', async () => {
      const response = await post(route)
        .send({ ...body, unexpected: 'private-value' })
        .expect(400);

      assertSafeError(response);
      expect(response.text).not.toContain('private-value');
    });
  });

  it('rejects malformed Google login credentials', async () => {
    const response = await post('login')
      .send({ credential: 'not-a-jwt', nonce: NONCE })
      .expect(400);

    assertSafeError(response);
  });

  it('rejects malformed Google login nonce', async () => {
    const response = await post('login')
      .send({ credential: 'aaa.bbb.ccc', nonce: 'invalid' })
      .expect(400);

    assertSafeError(response);
  });

  it('rejects a client-supplied Google subject', async () => {
    const response = await post('enrollment')
      .send({
        token: TOKEN,
        fullName: 'Synthetic Player',
        username: 'synthetic_player',
        subject: 'untrusted-subject',
      })
      .expect(400);

    assertSafeError(response);
  });

  it('rejects a client-supplied email', async () => {
    const response = await post('enrollment')
      .send({
        token: TOKEN,
        fullName: 'Synthetic Player',
        username: 'synthetic_player',
        email: 'untrusted@example.com',
      })
      .expect(400);

    assertSafeError(response);
  });

  it('rejects an invalid enrollment username', async () => {
    const response = await post('enrollment')
      .send({
        token: TOKEN,
        fullName: 'Synthetic Player',
        username: 'invalid username',
      })
      .expect(400);

    assertSafeError(response);
  });
});

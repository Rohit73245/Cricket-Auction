import 'reflect-metadata';

import {
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';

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

import { AuthModule } from '../auth.module.js';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  UsernameAvailabilityService,
} from '../account/username-availability.service.js';

import {
  AuthUsernameAvailabilityController,
} from './auth-username-availability.controller.js';

import {
  authNoStoreMiddleware,
} from './auth-no-store.middleware.js';

import {
  createAuthJsonRoutesMiddleware,
} from '../validation/auth-json-routes.middleware.js';

const ROUTE =
  '/api/v1/auth/username-availability';

const ORIGIN = 'http://localhost:4200';

describe('Username availability HTTP integration', () => {
  let app: INestApplication;

  const findUnique = vi.fn();

  beforeEach(async () => {
    findUnique.mockReset();
    findUnique.mockResolvedValue(null);

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      FRONTEND_URL: ORIGIN,
      AUTH_JWT_SECRET:
        randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: 'false',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthConfigModule,
        AuthModule,
      ],
      controllers: [
        AuthUsernameAvailabilityController,
      ],
      providers: [
        UsernameAvailabilityService,
        {
          provide: PrismaService,
          useValue: {
            user: { findUnique },
          },
        },
      ],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

    app = moduleRef.createNestApplication({
      logger: false,
      bodyParser: false,
    });

    app.setGlobalPrefix('api/v1');

    app.getHttpAdapter()
      .getInstance()
      .set('trust proxy', false);

    app.use(authNoStoreMiddleware);
    app.use(createAuthJsonRoutesMiddleware());

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app?.close();
  });

  function post() {
    return request(app.getHttpServer())
      .post(ROUTE)
      .set('Origin', ORIGIN);
  }

  function expectPrivateResponse(response: {
    headers: Record<string, unknown>;
  }) {
    expect(
      response.headers['cache-control'],
    ).toBe('no-store');

    expect(
      response.headers['set-cookie'],
    ).toBeUndefined();
  }

  it.each([
    'Rohit_123',
    'ROHIT_123',
    'rohit_123',
    'abc',
    'a.b-c_d',
    'a'.repeat(20),
  ])('checks valid username %s', async username => {
    const response = await post()
      .send({ username })
      .expect(200);

    expect(response.body).toEqual({
      available: true,
    });

    expect(findUnique).toHaveBeenCalledTimes(1);

    expect(findUnique).toHaveBeenCalledWith({
      where: {
        usernameNormalized: username.toLowerCase(),
      },
      select: { id: true },
    });

    expectPrivateResponse(response);
  });

  it('returns only availability for an existing user',
    async () => {
      findUnique.mockResolvedValue({
        id: 'private-user-id',
        email: 'private@example.com',
        passwordHash: 'private-password-hash',
      });

      const response = await post()
        .send({ username: 'Existing_User' })
        .expect(200);

      expect(response.body).toEqual({
        available: false,
      });

      expect(response.text)
        .not.toContain('private-user-id');

      expect(response.text)
        .not.toContain('private@example.com');

      expect(response.text)
        .not.toContain('private-password-hash');

      expectPrivateResponse(response);
    },
  );

  it.each([
    '',
    'ab',
    'a'.repeat(21),
    ' leading',
    'trailing ',
    'abc def',
    'abc\n',
    'abc\t',
    'abc@def',
    'abc/def',
    'abc😀',
    null,
    123,
    true,
    [],
    {},
  ])('rejects invalid username %j', async username => {
    const response = await post()
      .send({ username })
      .expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Invalid authentication request.',
      error: 'Bad Request',
    });

    expect(findUnique).not.toHaveBeenCalled();
    expectPrivateResponse(response);
  });

  it.each([
    '{}',
    '[]',
    '{"username":"valid_user",}',
    '{"username":"valid_user","username":"other_user"}',
    '{"username":"valid_user","role":"HOST"}',
    '{"username":"valid_user","email":"private@example.com"}',
    '{"username":"valid_user","__proto__":{"polluted":true}}',
  ])('rejects malformed or unexpected JSON %s',
    async body => {
      const response = await post()
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Invalid authentication request.',
        error: 'Bad Request',
      });

      expect(findUnique).not.toHaveBeenCalled();
      expectPrivateResponse(response);
    },
  );

  it.each([
    'text/plain',
    'application/x-www-form-urlencoded',
    'application/json; charset=iso-8859-1',
  ])('rejects unsupported content type %s',
    async contentType => {
      const response = await post()
        .set('Content-Type', contentType)
        .send('{"username":"valid_user"}')
        .expect(415);

      expect(findUnique).not.toHaveBeenCalled();
      expectPrivateResponse(response);
    },
  );

  it('rejects unsupported content encoding',
    async () => {
      const response = await post()
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'gzip')
        .send('{"username":"valid_user"}')
        .expect(415);

      expect(findUnique).not.toHaveBeenCalled();
      expectPrivateResponse(response);
    },
  );

  it('rejects oversized JSON before database access',
    async () => {
      const response = await post()
        .send({
          username: 'a'.repeat(1024 * 1024),
        })
        .expect(413);

      expect(findUnique).not.toHaveBeenCalled();
      expectPrivateResponse(response);
    },
  );

  it.each([
    'https://untrusted.example',
    'http://localhost:4201',
    'null',
  ])('rejects untrusted origin %s', async origin => {
    const response = await request(app.getHttpServer())
      .post(ROUTE)
      .set('Origin', origin)
      .send({ username: 'valid_user' })
      .expect(403);

    expect(findUnique).not.toHaveBeenCalled();
    expectPrivateResponse(response);
  });

  it('rejects missing origin', async () => {
    const response = await request(app.getHttpServer())
      .post(ROUTE)
      .send({ username: 'valid_user' })
      .expect(403);

    expect(findUnique).not.toHaveBeenCalled();
    expectPrivateResponse(response);
  });

  it('returns a safe error when the database fails',
    async () => {
      findUnique.mockRejectedValue(
        new Error('private-database-error'),
      );

      const response = await post()
        .send({ username: 'valid_user' })
        .expect(503);

      expect(response.body.message).toBe(
        'Authentication temporarily unavailable. Please try again.',
      );

      expect(response.text)
        .not.toContain('private-database-error');

      expectPrivateResponse(response);
    },
  );

  it('enforces exactly 30 requests per minute',
    async () => {
      for (let index = 1; index <= 30; index++) {
        const response = await post()
          .send({ username: 'valid_user' })
          .expect(200);

        expect(Number(
          response.headers['x-ratelimit-limit'],
        )).toBe(30);

        expect(Number(
          response.headers['x-ratelimit-remaining'],
        )).toBe(30 - index);
      }

      const blocked = await post()
        .send({ username: 'another_user' })
        .expect(429);

      expect(blocked.body.message).toBe(
        'Too many requests. Please try again later.',
      );

      expect(Number(
        blocked.headers['retry-after'],
      )).toBeGreaterThan(0);

      expect(findUnique).toHaveBeenCalledTimes(30);
      expectPrivateResponse(blocked);
    },
  );

  it('does not allow spoofed forwarding headers to bypass limits',
    async () => {
      for (let index = 1; index <= 30; index++) {
        await post()
          .set('X-Forwarded-For', `192.0.2.${index}`)
          .set('X-Real-IP', `198.51.100.${index}`)
          .send({ username: 'valid_user' })
          .expect(200);
      }

      await post()
        .set('X-Forwarded-For', '192.0.2.100')
        .send({ username: 'another_user' })
        .expect(429);

      expect(findUnique).toHaveBeenCalledTimes(30);
    },
  );

  it('recovers at the exact rate-limit expiry boundary',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] });

      const start = Date.parse(
        '2026-12-12T08:00:00.000Z',
      );

      vi.setSystemTime(start);

      for (let index = 0; index < 30; index++) {
        await post()
          .send({ username: 'valid_user' })
          .expect(200);
      }

      vi.setSystemTime(start + 59_999);

      await post()
        .send({ username: 'valid_user' })
        .expect(429);

      vi.setSystemTime(start + 60_000);

      const recovered = await post()
        .send({ username: 'valid_user' })
        .expect(200);

      expect(Number(
        recovered.headers['x-ratelimit-remaining'],
      )).toBe(29);

      expect(findUnique).toHaveBeenCalledTimes(31);
    },
  );

  it('enforces the remaining allowance under concurrent requests',
    async () => {
      for (let index = 0; index < 25; index++) {
        await post()
          .send({ username: 'valid_user' })
          .expect(200);
      }

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          post().send({ username: 'valid_user' }),
        ),
      );

      expect(results.filter(
        result => result.status === 200,
      )).toHaveLength(5);

      expect(results.filter(
        result => result.status === 429,
      )).toHaveLength(5);

      expect(findUnique).toHaveBeenCalledTimes(30);

      for (const response of results) {
        expectPrivateResponse(response);
      }
    },
  );
});

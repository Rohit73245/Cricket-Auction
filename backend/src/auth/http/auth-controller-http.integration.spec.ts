import 'reflect-metadata';

import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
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

import type {
  Request,
  Response,
  NextFunction,
} from 'express';

import request from 'supertest';
import cookieParser from 'cookie-parser';

import { AuthHttpModule } from './auth-http.module.js';
import {
  authNoStoreMiddleware,
} from './auth-no-store.middleware.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  RegistrationWorkflowService,
} from '../workflow/registration-workflow.service.js';

import {
  LoginWorkflowService,
} from '../workflow/login-workflow.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AuthRateLimitGuard,
} from '../rate-limit/auth-rate-limit.guard.js';

import {
  RefreshCookieService,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from '../cookies/refresh-cookie.service.js';

import {
  createAuthJsonMiddleware,
} from '../validation/auth-json.middleware.js';

import {
  createHttpCorsOptions,
} from './http-cors.config.js';

const BASE = '/api/v1/auth';
const ORIGIN = 'http://localhost:4200';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const PASSWORD = 'SyntheticPassword123!';

const LOGIN = {
  identifier: 'synthetic_user',
  password: PASSWORD,
};

const REGISTER = {
  fullName: 'Synthetic Test User',
  username: 'synthetic_user',
  email: 'synthetic@example.com',
  password: PASSWORD,
  confirmPassword: PASSWORD,
};

const ACCOUNT = {
  id: USER_ID,
  fullName: REGISTER.fullName,
  username: REGISTER.username,
  email: REGISTER.email,
  emailVerified: false,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

const REFRESH_TOKEN = randomBytes(32)
  .toString('base64url');

const PUBLIC_LOGIN = {
  userId: USER_ID,
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer',
  expiresIn: 900,
};

describe('Authentication controller HTTP integration', () => {
  let app: INestApplication | undefined;

  const registration = {
    register: vi.fn(),
  };

  const loginWorkflow = {
    login: vi.fn(),
  };

  const revocations = {
    revokeSession: vi.fn(),
  };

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

        return new Proxy(
          forbiddenDatabaseOperation,
          {
            get: () => forbiddenDatabaseOperation,
          },
        );
      },
    },
  );

  function post(
    route: string,
    origin: string = ORIGIN,
  ) {
    return request(app!.getHttpServer())
      .post(`${BASE}/${route}`)
      .set('Origin', origin);
  }

  beforeEach(async (context) => {
    const productionMode =
      context.task.name.startsWith('production-mode:');
    vi.resetAllMocks();

    registration.register.mockResolvedValue({
      ...ACCOUNT,
      passwordHash: 'synthetic-private-hash',
    });

    loginWorkflow.login.mockResolvedValue({
      ...PUBLIC_LOGIN,
      sessionId: SESSION_ID,
      refreshToken: REFRESH_TOKEN,
      sessionCreatedAt: new Date().toISOString(),
      sessionExpiresAt: new Date(
        Date.now() + 30 * 24 * 60 * 60 * 1000,
      ).toISOString(),
      passwordHash: 'synthetic-private-hash',
    });

    revocations.revokeSession.mockResolvedValue(undefined);

    const config = parseAuthConfig({
      NODE_ENV: productionMode ? 'production' : 'test',
      FRONTEND_URL: productionMode
        ? 'https://auction.example.com'
        : ORIGIN,
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
      AUTH_COOKIE_SECURE: productionMode ? 'true' : 'false',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AuthHttpModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(RegistrationWorkflowService)
      .useValue(registration)
      .overrideProvider(LoginWorkflowService)
      .useValue(loginWorkflow)
      .overrideProvider(SessionRevocationService)
      .useValue(revocations)
      .compile();

    app = moduleRef.createNestApplication({
      logger: false,
    });

    app.setGlobalPrefix('api/v1');

    app.use(authNoStoreMiddleware);

    app.use((
      incoming: Request,
      response: Response,
      next: NextFunction,
    ) => {
      const mode =
        incoming.headers['x-synthetic-cookie-fixture'];

      if (mode === 'single') {
        response.setHeader(
          'Set-Cookie',
          'synthetic_preference=one; Path=/',
        );
      } else if (mode === 'multiple') {
        response.setHeader('Set-Cookie', [
          'synthetic_preference=one; Path=/',
          'synthetic_display=two; Path=/',
        ]);
      }

      next();
    });
    app.enableCors(createHttpCorsOptions(config));

    app.use(cookieParser());

    const middleware = createAuthJsonMiddleware();

    app.use((
      req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      const path = req.path
        .toLowerCase()
        .replace(/\/+$/, '');

      if (
        req.method === 'POST' &&
        (
          path === `${BASE}/login` ||
          path === `${BASE}/register`
        )
      ) {
        middleware(req, res, next);
        return;
      }

      next();
    });

    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }));

    app.useGlobalGuards(
      app.get(AuthRateLimitGuard),
    );

    await app.init();
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      vi.restoreAllMocks();
      expect(
        forbiddenDatabaseOperation,
      ).not.toHaveBeenCalled();
    }
  });

  it('registers through the actual HTTP module', async () => {
    const response = await post('register')
      .send(REGISTER)
      .expect(201);

    expect(response.body).toEqual(ACCOUNT);
    expect(response.headers['cache-control'])
      .toBe('no-store');
    expect(response.headers['set-cookie'])
      .toBeUndefined();
    expect(registration.register)
      .toHaveBeenCalledTimes(1);
    expect(loginWorkflow.login)
      .not.toHaveBeenCalled();
  });

  it('returns only approved login response fields', async () => {
    const response = await post('login')
      .send(LOGIN)
      .expect(200);

    expect(response.body).toEqual(PUBLIC_LOGIN);
    expect(response.headers['cache-control'])
      .toBe('no-store');
    expect(response.text)
      .not.toContain(REFRESH_TOKEN);
    expect(response.text)
      .not.toContain(SESSION_ID);
    expect(revocations.revokeSession)
      .not.toHaveBeenCalled();
  });

  it('delivers the refresh token through an HttpOnly cookie', async () => {
    const response = await post('login')
      .send(LOGIN)
      .expect(200);

    const cookies = response.headers['set-cookie'];

    expect(Array.isArray(cookies)).toBe(true);

    const cookie = String(cookies[0]);

    expect(cookie).toContain(
      `${REFRESH_COOKIE_NAME}=${REFRESH_TOKEN}`,
    );

    expect(cookie).toContain('HttpOnly');

    expect(cookie).toContain(
      `Path=${REFRESH_COOKIE_PATH}`,
    );

    expect(cookie).toMatch(/SameSite=/i);
    expect(cookie).not.toMatch(/;\s*Domain=/i);
    expect(response.body)
      .not.toHaveProperty('refreshToken');
  });

  it('rejects invalid registration fields before the workflow', async () => {
    await post('register')
      .send({ username: 'x' })
      .expect(400);

    expect(registration.register)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid login fields before the workflow', async () => {
    await post('login')
      .send({ identifier: LOGIN.identifier })
      .expect(400);

    expect(loginWorkflow.login)
      .not.toHaveBeenCalled();
  });

  it('rejects unexpected registration properties', async () => {
    await post('register')
      .send({ ...REGISTER, role: 'HOST' })
      .expect(400);

    expect(registration.register)
      .not.toHaveBeenCalled();
  });

  it('rejects unexpected login properties', async () => {
    await post('login')
      .send({ ...LOGIN, emailVerified: true })
      .expect(400);

    expect(loginWorkflow.login)
      .not.toHaveBeenCalled();
  });

  it('rejects malformed JSON before login', async () => {
    await post('login')
      .set('Content-Type', 'application/json')
      .send('{"identifier":')
      .expect(400);

    expect(loginWorkflow.login)
      .not.toHaveBeenCalled();
  });

  it('rejects an untrusted registration origin', async () => {
    await post('register', 'https://untrusted.example')
      .send(REGISTER)
      .expect(403);

    expect(registration.register)
      .not.toHaveBeenCalled();
  });

  it('rejects an untrusted login origin', async () => {
    await post('login', 'https://untrusted.example')
      .send(LOGIN)
      .expect(403);

    expect(loginWorkflow.login)
      .not.toHaveBeenCalled();
  });

  it('preserves duplicate account conflict responses', async () => {
    registration.register.mockRejectedValueOnce(
      new ConflictException('Account conflict.'),
    );

    const response = await post('register')
      .send(REGISTER)
      .expect(409);

    expect(response.headers['set-cookie'])
      .toBeUndefined();
  });

  it('preserves invalid credential responses without cookies', async () => {
    loginWorkflow.login.mockRejectedValueOnce(
      new UnauthorizedException(
        'Invalid authentication credentials.',
      ),
    );

    const response = await post('login')
      .send(LOGIN)
      .expect(401);

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(revocations.revokeSession)
      .not.toHaveBeenCalled();
  });

  it('preserves authentication availability failures', async () => {
    loginWorkflow.login.mockRejectedValueOnce(
      new ServiceUnavailableException(),
    );

    const response = await post('login')
      .send(LOGIN)
      .expect(503);

    expect(response.headers['set-cookie'])
      .toBeUndefined();
  });

  it('compensates only the new session when cookie delivery fails', async () => {
    vi.spyOn(
      app!.get(RefreshCookieService),
      'set',
    ).mockImplementationOnce(() => {
      throw new Error('synthetic-private-cookie-error');
    });

    const response = await post('login')
      .send(LOGIN)
      .expect(503);

    expect(response.text)
      .not.toContain('synthetic-private-cookie-error');

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );
  });

  it('enforces request-level login rate limiting', async () => {
    let blocked = false;

    for (let attempt = 0; attempt < 100; attempt++) {
      const callsBefore =
        loginWorkflow.login.mock.calls.length;

      const response = await post('login')
        .send(LOGIN);

      if (response.status === 429) {
        expect(loginWorkflow.login.mock.calls.length)
          .toBe(callsBefore);

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        blocked = true;
        break;
      }

      expect(response.status).toBe(200);
    }

    expect(blocked).toBe(true);
  });

  it('enforces request-level registration rate limiting', async () => {
    let blocked = false;

    for (let attempt = 0; attempt < 100; attempt++) {
      const callsBefore =
        registration.register.mock.calls.length;

      const response = await post('register')
        .send(REGISTER);

      if (response.status === 429) {
        expect(registration.register.mock.calls.length)
          .toBe(callsBefore);

        blocked = true;
        break;
      }

      expect(response.status).toBe(201);
    }

    expect(blocked).toBe(true);
  });

  it('preserves the original absolute session expiry in the cookie', async () => {
    const expiry = new Date(
      Math.floor(Date.now() / 1000) * 1000
      + 7 * 24 * 60 * 60 * 1000,
    );

    loginWorkflow.login.mockResolvedValueOnce({
      ...PUBLIC_LOGIN,
      sessionId: SESSION_ID,
      refreshToken: REFRESH_TOKEN,
      sessionCreatedAt: new Date(
        expiry.getTime() - 30 * 24 * 60 * 60 * 1000,
      ).toISOString(),
      sessionExpiresAt: expiry.toISOString(),
    });

    const response = await post('login')
      .send(LOGIN)
      .expect(200);

    const cookie = String(
      response.headers['set-cookie'][0],
    );

    const match = /(?:^|;\s*)Expires=([^;]+)/i.exec(cookie);

    expect(match).not.toBeNull();

    const cookieExpiry = new Date(match![1]).getTime();

    expect(Number.isFinite(cookieExpiry)).toBe(true);

    // The cookie service deliberately rounds remaining
    // lifetime down to whole seconds.
    expect(cookieExpiry).toBeLessThanOrEqual(
      expiry.getTime(),
    );

    expect(cookieExpiry).toBeGreaterThanOrEqual(
      expiry.getTime() - 1000,
    );

    const maxAgeMatch =
      /(?:^|;\s*)Max-Age=(\d+)(?:;|$)/i.exec(cookie);

    expect(maxAgeMatch).not.toBeNull();

    const maxAgeSeconds = Number(maxAgeMatch![1]);

    expect(Number.isSafeInteger(maxAgeSeconds)).toBe(true);
    expect(maxAgeSeconds).toBeGreaterThan(0);
    expect(maxAgeSeconds).toBeLessThanOrEqual(
      7 * 24 * 60 * 60,
    );
  });

  it('rejects duplicate JSON properties before login', async () => {
    const response = await post('login')
      .set('Content-Type', 'application/json')
      .send(
        '{"identifier":"synthetic_user",'
        + '"identifier":"another_user",'
        + '"password":"SyntheticPassword123!"}',
      );

    expect(response.status).toBe(400);
    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rejects a JSON array instead of a registration object', async () => {
    await post('register')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify([REGISTER]))
      .expect(400);

    expect(registration.register).not.toHaveBeenCalled();
  });

  it('preserves registration service availability failures', async () => {
    registration.register.mockRejectedValueOnce(
      new ServiceUnavailableException(),
    );

    const response = await post('register')
      .send(REGISTER)
      .expect(503);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('sanitizes HTTP errors when cookie delivery and compensation both fail', async () => {
    vi.spyOn(
      app!.get(RefreshCookieService),
      'set',
    ).mockImplementationOnce(() => {
      throw new Error('private-cookie-failure');
    });

    revocations.revokeSession.mockRejectedValueOnce(
      new Error('private-revocation-failure'),
    );

    const response = await post('login')
      .send(LOGIN)
      .expect(503);

    expect(response.text).not.toContain('private-cookie-failure');
    expect(response.text).not.toContain('private-revocation-failure');
    expect(response.text).not.toContain(REFRESH_TOKEN);
    expect(response.text).not.toContain(SESSION_ID);
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('prevents caching of failed login responses', async () => {
    loginWorkflow.login.mockRejectedValueOnce(
      new UnauthorizedException(
        'Invalid authentication credentials.',
      ),
    );

    const response = await post('login')
      .send(LOGIN)
      .expect(401);

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('prevents caching of failed registration responses', async () => {
    registration.register.mockRejectedValueOnce(
      new ConflictException('Account conflict.'),
    );

    const response = await post('register')
      .send(REGISTER)
      .expect(409);

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('prevents caching of request validation failures', async () => {
    const response = await post('login')
      .send({ identifier: LOGIN.identifier })
      .expect(400);

    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('prevents caching of untrusted origin failures', async () => {
    const response = await post(
      'login',
      'https://untrusted.example',
    )
      .send(LOGIN)
      .expect(403);

    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('prevents caching of malformed JSON failures', async () => {
    const response = await post('login')
      .set('Content-Type', 'application/json')
      .send('{"identifier":')
      .expect(400);

    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('prevents caching of request rate limit failures', async () => {
    let blocked = false;

    for (let attempt = 0; attempt < 100; attempt++) {
      const callsBefore =
        loginWorkflow.login.mock.calls.length;

      const response = await post('login')
        .send(LOGIN);

      if (response.status === 429) {
        expect(loginWorkflow.login.mock.calls.length)
          .toBe(callsBefore);

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expect(response.headers['cache-control'])
          .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);

        blocked = true;
        break;
      }

      expect(response.status).toBe(200);
    }

    expect(blocked).toBe(true);
  });

  it('does not expose a refresh credential after partial cookie issuance failure', async () => {
    const service = app!.get(RefreshCookieService);

    const actualSet = service.set.bind(service);

    vi.spyOn(service, 'set')
      .mockImplementationOnce((...args) => {
        actualSet(...args);

        throw new Error(
          'synthetic-partial-cookie-delivery-failure',
        );
      });

    const response = await post('login')
      .send(LOGIN)
      .expect(503);

    expect(response.text)
      .not.toContain(REFRESH_TOKEN);

    expect(response.text)
      .not.toContain(
        'synthetic-partial-cookie-delivery-failure',
      );

    expect(
      JSON.stringify(response.headers['set-cookie'] ?? []),
    ).not.toContain(REFRESH_TOKEN);

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );
  });

  it('rejects registration requests without a trusted Origin header', async () => {
    const response = await request(
      app!.getHttpServer(),
    )
      .post(`${BASE}/register`)
      .send(REGISTER)
      .expect(403);

    expect(registration.register).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('preserves one unrelated cookie after partial issuance failure', async () => {
    const service = app!.get(RefreshCookieService);
    const actualSet = service.set.bind(service);

    vi.spyOn(service, 'set')
      .mockImplementationOnce((...args) => {
        actualSet(...args);
        throw new Error('synthetic-cookie-failure');
      });

    const response = await post('login')
      .set('x-synthetic-cookie-fixture', 'single')
      .send(LOGIN)
      .expect(503);

    expect(response.headers['set-cookie']).toEqual([
      'synthetic_preference=one; Path=/',
    ]);

    expect(response.text).not.toContain(REFRESH_TOKEN);

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );
  });

  it('preserves multiple unrelated cookies after partial issuance failure', async () => {
    const service = app!.get(RefreshCookieService);
    const actualSet = service.set.bind(service);

    vi.spyOn(service, 'set')
      .mockImplementationOnce((...args) => {
        actualSet(...args);
        throw new Error('synthetic-cookie-failure');
      });

    const response = await post('login')
      .set('x-synthetic-cookie-fixture', 'multiple')
      .send(LOGIN)
      .expect(503);

    expect(response.headers['set-cookie']).toEqual([
      'synthetic_preference=one; Path=/',
      'synthetic_display=two; Path=/',
    ]);

    expect(response.text).not.toContain(REFRESH_TOKEN);

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );
  });

  it('production-mode: issues the correct secure login cookie', async () => {
    const response = await post(
      'login',
      'https://auction.example.com',
    )
      .send(LOGIN)
      .expect(200);

    const values = response.headers['set-cookie'];

    expect(Array.isArray(values)).toBe(true);
    expect(values).toHaveLength(1);

    const cookie = values[0] as string;

    expect(cookie).toContain(
      `${REFRESH_COOKIE_NAME}=${REFRESH_TOKEN}`,
    );

    expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);
    expect(cookie).toMatch(/;\s*HttpOnly(?:;|$)/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax(?:;|$)/i);

    expect(cookie).toContain(
      `Path=${REFRESH_COOKIE_PATH}`,
    );

    expect(cookie).not.toMatch(/;\s*Domain=/i);

    const maxAge = cookie.match(/;\s*Max-Age=(\d+)/i);

    expect(maxAge).not.toBeNull();
    expect(Number(maxAge![1])).toBeGreaterThan(0);
    expect(Number(maxAge![1])).toBeLessThanOrEqual(
      30 * 24 * 60 * 60,
    );

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);

    expect(response.headers['access-control-allow-origin'])
      .toBe('https://auction.example.com');

    expect(response.headers['access-control-allow-credentials'])
      .toBe('true');

    expect(response.text).not.toContain(REFRESH_TOKEN);
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('production-mode: rejects the local development origin', async () => {
    const response = await post('login', ORIGIN)
      .send(LOGIN)
      .expect(403);

    expect(loginWorkflow.login).not.toHaveBeenCalled();

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(response.headers['access-control-allow-origin'])
      .toBeUndefined();

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
  });

  it('production-mode: rejects partial secure cookie issuance', async () => {
    const service = app!.get(RefreshCookieService);
    const actualSet = service.set.bind(service);

    vi.spyOn(service, 'set')
      .mockImplementationOnce((...args) => {
        actualSet(...args);
        throw new Error('synthetic-secure-cookie-failure');
      });

    const response = await post(
      'login',
      'https://auction.example.com',
    )
      .send(LOGIN)
      .expect(503);

    expect(response.headers['set-cookie'])
      .toBeUndefined();

    expect(response.text).not.toContain(REFRESH_TOKEN);

    expect(response.headers['cache-control'])
      .toMatch(/(?:^|,\s*)no-store(?:,|$)/i);

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );
  });
});

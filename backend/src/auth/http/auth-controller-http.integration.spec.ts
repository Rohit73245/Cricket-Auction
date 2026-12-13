import 'reflect-metadata';

import {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import {
  SessionLookupService,
} from '../session/session-lookup.service.js';
import { HttpException } from '@nestjs/common';
import {
  RefreshWorkflowService,
} from '../workflow/refresh-workflow.service.js';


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

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import {
  SessionCookieOwnershipService,
} from '../session/session-cookie-ownership.service.js';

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

const ROTATED_TOKEN = randomBytes(32).toString('base64url');
const REFRESH_COOKIE = `${REFRESH_COOKIE_NAME}=${REFRESH_TOKEN}`;

const PUBLIC_LOGIN = {
  userId: USER_ID,
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer',
  expiresIn: 900,
};

describe('Authentication controller HTTP integration', () => {
  let app: INestApplication | undefined;
  let logoutAccessToken: string;
  let signedLogoutIssuedAtMs: number;

  const accounts = {
    findOwnAccountById: vi.fn(),
  };

  const activeSessions = {
    findActiveSession: vi.fn(),
  };

  const ownership = {
    belongsToSession: vi.fn(),
  };

  const registration = {
    register: vi.fn(),
  };

  const loginWorkflow = {
    login: vi.fn(),
  };

  const refreshWorkflow = {
    refresh: vi.fn(),
    refreshBound: vi.fn(),
  };

  const signedRefreshRotations = {
    rotate: vi.fn(),
    rotateBound: vi.fn(),
  };

  const revocations = {
    revokeSession: vi.fn(),
    revokeSessionWithCurrentRefreshHash: vi.fn(),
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

    accounts.findOwnAccountById.mockResolvedValue({
      ...ACCOUNT,
      passwordHash: 'private-account-password-hash',
      refreshTokenHash: 'private-refresh-hash',
      sessionId: SESSION_ID,
      role: 'HOST',
    });

    activeSessions.findActiveSession.mockResolvedValue({
      userId: USER_ID,
      sessionId: SESSION_ID,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(
        Date.now() + 86400000,
      ).toISOString(),
      lastUsedAt: new Date().toISOString(),
    });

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

    refreshWorkflow.refresh.mockResolvedValue({
      ...PUBLIC_LOGIN,
      sessionId: SESSION_ID,
      refreshToken: ROTATED_TOKEN,
      sessionCreatedAt: new Date(
        Date.now() - 23 * 86400000,
      ).toISOString(),
      sessionExpiresAt: new Date(
        Date.now() + 7 * 86400000,
      ).toISOString(),
    });

    revocations.revokeSession.mockResolvedValue({
      kind: 'REVOKED',
    });

    revocations.revokeSessionWithCurrentRefreshHash.mockResolvedValue({
      kind: 'REVOKED',
    });

    ownership.belongsToSession.mockImplementation(
      async (token: unknown) => token === REFRESH_TOKEN,
    );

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
      .overrideProvider(RefreshWorkflowService)
      .useValue(refreshWorkflow)
      .overrideProvider(SessionRevocationService)
      .useValue(revocations)
      .overrideProvider(AccountLookupService)
      .useValue(accounts)
      .overrideProvider(SessionLookupService)
      .useValue(activeSessions)
      .overrideProvider(SessionCookieOwnershipService)
      .useValue(ownership)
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

    await app.init();

    const credentials = await app.get(
      AccessTokenService,
    ).issue({
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    logoutAccessToken = credentials.accessToken;
    signedLogoutIssuedAtMs = Date.now();

    const realRefreshWorkflow = new RefreshWorkflowService(
      signedRefreshRotations as unknown as
        ConstructorParameters<typeof RefreshWorkflowService>[0],
      revocations as unknown as
        ConstructorParameters<typeof RefreshWorkflowService>[1],
      app.get(AccessTokenService),
    );

    signedRefreshRotations.rotateBound.mockResolvedValue({
      userId: USER_ID,
      sessionId: SESSION_ID,
      refreshToken: ROTATED_TOKEN,
      createdAt: new Date(
        Date.now() - 23 * 86400000,
      ).toISOString(),
      expiresAt: new Date(
        Date.now() + 7 * 86400000,
      ).toISOString(),
    });

    refreshWorkflow.refreshBound.mockImplementation(
      (token: unknown, evidence: unknown) =>
        realRefreshWorkflow.refreshBound(token, evidence),
    );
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


  function refreshRequest(origin = ORIGIN) {
    return post('refresh', origin)
      .set('Cookie', REFRESH_COOKIE);
  }

  it('refreshes through the actual HTTP module', async () => {
    const response = await refreshRequest().expect(200);

    expect(response.body).toEqual(PUBLIC_LOGIN);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text).not.toContain(ROTATED_TOKEN);
    expect(response.text).not.toContain(REFRESH_TOKEN);
    expect(response.text).not.toContain(SESSION_ID);

    expect(refreshWorkflow.refresh)
      .toHaveBeenCalledExactlyOnceWith(REFRESH_TOKEN);

    expect(revocations.revokeSession).not.toHaveBeenCalled();
    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(registration.register).not.toHaveBeenCalled();
  });

  it('issues only the rotated refresh cookie', async () => {
    const response = await refreshRequest().expect(200);
    const values = response.headers['set-cookie'];

    expect(values).toHaveLength(1);

    const cookie = String(values[0]);

    expect(cookie).toContain(
      `${REFRESH_COOKIE_NAME}=${ROTATED_TOKEN}`,
    );
    expect(cookie).not.toContain(REFRESH_TOKEN);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain(`Path=${REFRESH_COOKIE_PATH}`);
    expect(cookie).not.toMatch(/;\s*Domain=/i);
  });

  it('preserves the original absolute expiry on refresh', async () => {
    const expiry = new Date(
      Math.floor(Date.now() / 1000) * 1000 + 86400000,
    );

    refreshWorkflow.refresh.mockResolvedValueOnce({
      ...PUBLIC_LOGIN,
      sessionId: SESSION_ID,
      refreshToken: ROTATED_TOKEN,
      sessionCreatedAt: new Date(
        expiry.getTime() - 30 * 86400000,
      ).toISOString(),
      sessionExpiresAt: expiry.toISOString(),
    });

    const response = await refreshRequest().expect(200);
    const cookie = String(response.headers['set-cookie'][0]);
    const match = /(?:^|;\s*)Expires=([^;]+)/i.exec(cookie);

    expect(match).not.toBeNull();

    const actual = new Date(match![1]).getTime();

    expect(actual).toBeLessThanOrEqual(expiry.getTime());
    expect(actual).toBeGreaterThanOrEqual(
      expiry.getTime() - 1000,
    );
  });

  it('rejects refresh without a cookie', async () => {
    const response = await post('refresh').expect(401);

    expect(response.body.message)
      .toBe('Invalid authentication credentials.');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it.each([
    `${REFRESH_COOKIE}; ${REFRESH_COOKIE}`,
    `${REFRESH_COOKIE_NAME}=`,
    `${REFRESH_COOKIE_NAME}="${REFRESH_TOKEN}"`,
    `${REFRESH_COOKIE_NAME}=token%ZZ`,
  ])('rejects malformed refresh cookie %#', async cookie => {
    const response = await post('refresh')
      .set('Cookie', cookie)
      .expect(401);

    expect(response.body.message)
      .toBe('Invalid authentication credentials.');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { refreshToken: REFRESH_TOKEN },
    { accessToken: 'unexpected' },
    { unexpected: true },
    [],
  ])('rejects refresh request body %#', async body => {
    const response = await refreshRequest()
      .send(body)
      .expect(400);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects non-JSON refresh payloads', async () => {
    await refreshRequest()
      .set('Content-Type', 'text/plain')
      .send('unexpected')
      .expect(400);

    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON refresh payloads', async () => {
    const response = await refreshRequest()
      .set('Content-Type', 'application/json')
      .send('{"unexpected":')
      .expect(400);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects query parameters on refresh', async () => {
    await refreshRequest()
      .query({ unexpected: 'value' })
      .expect(400);

    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects malformed authorization on refresh', async () => {
    await refreshRequest()
      .set('Authorization', 'Bearer unexpected')
      .expect(401);

    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects an untrusted refresh origin', async () => {
    const response = await refreshRequest(
      'https://untrusted.example',
    ).expect(403);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('rejects refresh without Origin', async () => {
    const response = await request(app!.getHttpServer())
      .post(`${BASE}/refresh`)
      .set('Cookie', REFRESH_COOKIE)
      .expect(403);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it.each([
    [401, new UnauthorizedException(
      'Invalid authentication credentials.',
    )],
    [409, new ConflictException(
      'Refresh request already processed.',
    )],
    [429, new HttpException(
      'Too many authentication requests. Please try again later.',
      429,
    )],
    [503, new ServiceUnavailableException(
      'Authentication temporarily unavailable. Please try again.',
    )],
  ] as const)(
    'preserves refresh failure %i without changing cookies',
    async (code, error) => {
      refreshWorkflow.refresh.mockRejectedValueOnce(error);

      const response = await refreshRequest().expect(code);

      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.text).not.toContain(REFRESH_TOKEN);
      expect(response.text).not.toContain(ROTATED_TOKEN);
      expect(response.text).not.toContain(SESSION_ID);
      expect(revocations.revokeSession).not.toHaveBeenCalled();
    },
  );

  it('preserves unrelated cookies on partial refresh issuance failure', async () => {
    const service = app!.get(RefreshCookieService);
    const actualSet = service.set.bind(service);

    vi.spyOn(service, 'set').mockImplementationOnce((...args) => {
      actualSet(...args);
      throw new Error('private-refresh-cookie-failure');
    });

    const response = await refreshRequest()
      .set('x-synthetic-cookie-fixture', 'multiple')
      .expect(503);

    expect(response.headers['set-cookie']).toEqual([
      'synthetic_preference=one; Path=/',
      'synthetic_display=two; Path=/',
    ]);

    expect(response.text).not.toContain(ROTATED_TOKEN);
    expect(response.text).not.toContain('private-refresh-cookie-failure');

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('sanitizes failed refresh compensation', async () => {
    vi.spyOn(app!.get(RefreshCookieService), 'set')
      .mockImplementationOnce(() => {
        throw new Error('private-cookie-error');
      });

    revocations.revokeSession.mockRejectedValueOnce(
      new Error('private-database-error'),
    );

    const response = await refreshRequest().expect(503);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text).not.toContain('private-cookie-error');
    expect(response.text).not.toContain('private-database-error');
    expect(response.text).not.toContain(ROTATED_TOKEN);

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('enforces the refresh IP limit at exactly 120 requests', async () => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await refreshRequest().expect(200);
    }

    const response = await refreshRequest().expect(429);

    expect(refreshWorkflow.refresh).toHaveBeenCalledTimes(120);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('production-mode: issues a Secure rotated refresh cookie', async () => {
    const response = await refreshRequest(
      'https://auction.example.com',
    ).expect(200);

    const cookie = String(response.headers['set-cookie'][0]);

    expect(cookie).toContain(
      `${REFRESH_COOKIE_NAME}=${ROTATED_TOKEN}`,
    );
    expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);
    expect(cookie).toMatch(/;\s*HttpOnly(?:;|$)/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax(?:;|$)/i);

    expect(response.headers['access-control-allow-origin'])
      .toBe('https://auction.example.com');

    expect(response.headers['access-control-allow-credentials'])
      .toBe('true');
  });

  it('production-mode: rejects refresh from the development origin', async () => {
    const response = await refreshRequest().expect(403);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['access-control-allow-origin'])
      .toBeUndefined();

    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
  });


  function logoutRequest(origin = ORIGIN) {
    return post('logout', origin)
      .set('Authorization', `Bearer ${logoutAccessToken}`)
      .set('Cookie', REFRESH_COOKIE);
  }

  it('logs out through the actual HTTP module', async () => {
    const response = await logoutRequest().expect(204);

    expect(response.text).toBe('');
    expect(response.headers['cache-control']).toBe('no-store');

    expect(ownership.belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        REFRESH_TOKEN,
        USER_ID,
        SESSION_ID,
      );

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );

    expect(loginWorkflow.login).not.toHaveBeenCalled();
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
    expect(registration.register).not.toHaveBeenCalled();
  });

  it('clears only the owned refresh cookie', async () => {
    const response = await logoutRequest().expect(204);

    const values = response.headers['set-cookie'];

    expect(values).toHaveLength(1);

    const cookie = String(values[0]);

    expect(cookie.startsWith(`${REFRESH_COOKIE_NAME}=;`))
      .toBe(true);

    expect(cookie).toContain(`Path=${REFRESH_COOKIE_PATH}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toMatch(/;\s*Domain=/i);
    expect(cookie).not.toContain(REFRESH_TOKEN);

    const expiry = /(?:^|;\s*)Expires=([^;]+)/i.exec(cookie);

    expect(expiry).not.toBeNull();
    expect(new Date(expiry![1]).getTime())
      .toBeLessThan(Date.now());
  });

  it('preserves an unrelated refresh cookie on logout', async () => {
    ownership.belongsToSession.mockResolvedValueOnce(false);

    const response = await logoutRequest().expect(204);

    expect(response.headers['set-cookie']).toBeUndefined();

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('revokes the signed session without a refresh cookie', async () => {
    const response = await post('logout')
      .set('Authorization', `Bearer ${logoutAccessToken}`)
      .expect(204);

    expect(ownership.belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        null,
        USER_ID,
        SESSION_ID,
      );

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);

    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    `${REFRESH_COOKIE}; ${REFRESH_COOKIE}`,
    `${REFRESH_COOKIE_NAME}=`,
    `${REFRESH_COOKIE_NAME}="${REFRESH_TOKEN}"`,
    `${REFRESH_COOKIE_NAME}=token%ZZ`,
  ])('preserves malformed logout cookie %#', async cookie => {
    const response = await post('logout')
      .set('Authorization', `Bearer ${logoutAccessToken}`)
      .set('Cookie', cookie)
      .expect(204);

    expect(ownership.belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        null,
        USER_ID,
        SESSION_ID,
      );

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);

    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rejects logout without bearer authentication', async () => {
    const response = await post('logout')
      .set('Cookie', REFRESH_COOKIE)
      .expect(401);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    'Bearer invalid',
    'Basic invalid',
    'Bearer a.b.c',
  ])('rejects invalid logout authorization %#', async header => {
    const response = await post('logout')
      .set('Authorization', header)
      .set('Cookie', REFRESH_COOKIE)
      .expect(401);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('rejects a tampered signed access token', async () => {
    const parts = logoutAccessToken.split('.');

    expect(parts).toHaveLength(3);

    const signature = parts[2]!;

    parts[2] =
      (signature[0] === 'A' ? 'B' : 'A')
      + signature.slice(1);

    await post('logout')
      .set('Authorization', `Bearer ${parts.join('.')}`)
      .set('Cookie', REFRESH_COOKIE)
      .expect(401);

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { sessionId: SESSION_ID },
    { userId: USER_ID },
    { refreshToken: REFRESH_TOKEN },
    [],
  ])('rejects logout request body %#', async body => {
    const response = await logoutRequest()
      .send(body)
      .expect(400);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('rejects logout query parameters', async () => {
    await logoutRequest()
      .query({ sessionId: SESSION_ID })
      .expect(400);

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('rejects an untrusted logout origin', async () => {
    const response = await logoutRequest(
      'https://untrusted.example',
    ).expect(403);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('rejects logout without Origin', async () => {
    await request(app!.getHttpServer())
      .post(`${BASE}/logout`)
      .set('Authorization', `Bearer ${logoutAccessToken}`)
      .set('Cookie', REFRESH_COOKIE)
      .expect(403);

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('supports idempotent logout', async () => {
    await logoutRequest().expect(204);

    revocations.revokeSession.mockResolvedValueOnce({
      kind: 'ALREADY_REVOKED',
    });

    const response = await logoutRequest().expect(204);

    expect(response.headers['set-cookie']).toHaveLength(1);
    expect(revocations.revokeSession).toHaveBeenCalledTimes(2);
  });

  it('does not revoke when cookie ownership lookup fails', async () => {
    ownership.belongsToSession.mockRejectedValueOnce(
      new Error('private-ownership-database-error'),
    );

    const response = await logoutRequest().expect(503);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text)
      .not.toContain('private-ownership-database-error');

    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });

  it('does not clear cookies when revocation fails', async () => {
    revocations.revokeSession.mockRejectedValueOnce(
      new Error('private-logout-database-error'),
    );

    const response = await logoutRequest().expect(503);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text)
      .not.toContain('private-logout-database-error');
  });

  it('restores unrelated cookies after partial logout clearing failure', async () => {
    const service = app!.get(RefreshCookieService);
    const actualClear = service.clear.bind(service);

    vi.spyOn(service, 'clear')
      .mockImplementationOnce((...args) => {
        actualClear(...args);
        throw new Error('private-logout-cookie-error');
      });

    const response = await logoutRequest()
      .set('x-synthetic-cookie-fixture', 'multiple')
      .expect(503);

    expect(response.headers['set-cookie']).toEqual([
      'synthetic_preference=one; Path=/',
      'synthetic_display=two; Path=/',
    ]);

    expect(response.text)
      .not.toContain('private-logout-cookie-error');

    expect(revocations.revokeSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);
  });

  it('enforces the logout IP limit at exactly 120 requests', async () => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await logoutRequest().expect(204);
    }

    const response = await logoutRequest().expect(429);

    expect(ownership.belongsToSession)
      .toHaveBeenCalledTimes(120);

    expect(revocations.revokeSession)
      .toHaveBeenCalledTimes(120);

    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('production-mode: clears the owned cookie securely', async () => {
    const response = await logoutRequest(
      'https://auction.example.com',
    ).expect(204);

    const cookie = String(response.headers['set-cookie'][0]);

    expect(cookie.startsWith(`${REFRESH_COOKIE_NAME}=;`))
      .toBe(true);

    expect(cookie).toMatch(/;\s*Secure(?:;|$)/i);
    expect(cookie).toMatch(/;\s*HttpOnly(?:;|$)/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax(?:;|$)/i);
    expect(cookie).toContain(`Path=${REFRESH_COOKIE_PATH}`);

    expect(response.headers['access-control-allow-origin'])
      .toBe('https://auction.example.com');

    expect(response.headers['access-control-allow-credentials'])
      .toBe('true');
  });

  it('production-mode: rejects logout from development origin', async () => {
    const response = await logoutRequest().expect(403);

    expect(response.headers['set-cookie']).toBeUndefined();

    expect(ownership.belongsToSession).not.toHaveBeenCalled();
    expect(revocations.revokeSession).not.toHaveBeenCalled();
  });


  function accountRequest(origin: string | null = ORIGIN) {
    const incoming = request(app!.getHttpServer())
      .get(`${BASE}/me`)
      .set('Authorization', `Bearer ${logoutAccessToken}`);

    if (origin !== null) {
      incoming.set('Origin', origin);
    }

    return incoming;
  }

  it('returns only the seven approved own-account fields', async () => {
    const response = await accountRequest().expect(200);

    expect(response.body).toEqual(ACCOUNT);
    expect(Object.keys(response.body)).toHaveLength(7);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();

    expect(activeSessions.findActiveSession)
      .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);

    expect(accounts.findOwnAccountById)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);

    expect(response.text).not.toContain('private-account-password-hash');
    expect(response.text).not.toContain('private-refresh-hash');
    expect(response.text).not.toContain(SESSION_ID);

    expect(revocations.revokeSession).not.toHaveBeenCalled();
    expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
    expect(loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('checks active session before retrieving account', async () => {
    await accountRequest().expect(200);

    expect(
      activeSessions.findActiveSession.mock.invocationCallOrder[0],
    ).toBeLessThan(
      accounts.findOwnAccountById.mock.invocationCallOrder[0]!,
    );
  });

  it('rejects cookie-only account authentication', async () => {
    const response = await request(app!.getHttpServer())
      .get(`${BASE}/me`)
      .set('Origin', ORIGIN)
      .set('Cookie', REFRESH_COOKIE)
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(activeSessions.findActiveSession).not.toHaveBeenCalled();
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it.each([
    'Basic invalid',
    'Bearer invalid',
    'Bearer a.b.c',
  ])('rejects invalid account authorization %#', async header => {
    const response = await accountRequest()
      .set('Authorization', header)
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(activeSessions.findActiveSession).not.toHaveBeenCalled();
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects a tampered account access token', async () => {
    const parts = logoutAccessToken.split('.');
    const signature = parts[2]!;

    parts[2] =
      (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);

    await accountRequest()
      .set('Authorization', `Bearer ${parts.join('.')}`)
      .expect(401);

    expect(activeSessions.findActiveSession).not.toHaveBeenCalled();
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects inactive or revoked account sessions', async () => {
    activeSessions.findActiveSession.mockRejectedValueOnce(
      new UnauthorizedException('private-session-state'),
    );

    const response = await accountRequest().expect(401);

    expect(response.body.message)
      .toBe('Invalid authentication credentials.');

    expect(response.text).not.toContain('private-session-state');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('sanitizes session lookup failures', async () => {
    activeSessions.findActiveSession.mockRejectedValueOnce(
      new Error('private-session-database-error'),
    );

    const response = await accountRequest().expect(503);

    expect(response.text).not.toContain('private-session-database-error');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects a mismatched active session identity', async () => {
    activeSessions.findActiveSession.mockResolvedValueOnce({
      userId: USER_ID,
      sessionId: '33333333-3333-4333-8333-333333333333',
    });

    await accountRequest().expect(503);

    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects an account that no longer exists', async () => {
    accounts.findOwnAccountById.mockResolvedValueOnce(null);

    const response = await accountRequest().expect(401);

    expect(response.body.message)
      .toBe('Invalid authentication credentials.');

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects an unrelated account record', async () => {
    accounts.findOwnAccountById.mockResolvedValueOnce({
      ...ACCOUNT,
      id: '33333333-3333-4333-8333-333333333333',
    });

    const response = await accountRequest().expect(503);

    expect(response.text).not.toContain(ACCOUNT.email);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('sanitizes account lookup failures', async () => {
    accounts.findOwnAccountById.mockRejectedValueOnce(
      new Error('private-account-database-error'),
    );

    const response = await accountRequest().expect(503);

    expect(response.text).not.toContain('private-account-database-error');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rejects account selection through query parameters', async () => {
    const response = await accountRequest()
      .query({ userId: USER_ID })
      .expect(400);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(activeSessions.findActiveSession).not.toHaveBeenCalled();
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects account request bodies', async () => {
    const response = await accountRequest()
      .send({ userId: USER_ID })
      .expect(400);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(activeSessions.findActiveSession).not.toHaveBeenCalled();
    expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
  });

  it('allows bearer authentication without Origin', async () => {
    const response = await accountRequest(null).expect(200);

    expect(response.body).toEqual(ACCOUNT);
    expect(response.headers['access-control-allow-origin'])
      .toBeUndefined();
  });

  it('grants CORS permission to the configured account origin', async () => {
    const response = await accountRequest().expect(200);

    expect(response.headers['access-control-allow-origin'])
      .toBe(ORIGIN);

    expect(response.headers['access-control-allow-credentials'])
      .toBe('true');
  });

  it('does not grant account CORS permission to untrusted origins', async () => {
    const response = await accountRequest(
      'https://untrusted.example',
    ).expect(200);

    expect(response.headers['access-control-allow-origin'])
      .toBeUndefined();

    expect(response.headers['access-control-allow-credentials'])
      .toBeUndefined();
  });

  it('enforces the own-account IP limit at exactly 120 requests', async () => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await accountRequest().expect(200);
    }

    const response = await accountRequest().expect(429);

    expect(activeSessions.findActiveSession)
      .toHaveBeenCalledTimes(120);

    expect(accounts.findOwnAccountById)
      .toHaveBeenCalledTimes(120);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('production-mode: returns account data with correct CORS', async () => {
    const response = await accountRequest(
      'https://auction.example.com',
    ).expect(200);

    expect(response.body).toEqual(ACCOUNT);

    expect(response.headers['access-control-allow-origin'])
      .toBe('https://auction.example.com');

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  });


  describe('Session recovery signed-token HTTP integration', () => {
    function recover(token = logoutAccessToken) {
      return post('session-recovery')
        .set('Authorization', `Bearer ${token}`);
    }

    function expectNoRecoveryMutation(): void {
      expect(revocations.revokeSession)
        .not.toHaveBeenCalled();

      expect(revocations.revokeSessionWithCurrentRefreshHash)
        .not.toHaveBeenCalled();

      expect(refreshWorkflow.refresh)
        .not.toHaveBeenCalled();

      expect(refreshWorkflow.refreshBound)
        .not.toHaveBeenCalled();
    }

    it.each(['REVOKED', 'ALREADY_REVOKED'])(
      'confirms recovery result %s without modifying cookies',
      async (kind) => {
        revocations.revokeSession
          .mockResolvedValueOnce({ kind });

        const response = await recover()
          .set('Cookie', REFRESH_COOKIE)
          .expect(204);

        expect(response.text).toBe('');

        expect(response.headers['cache-control'])
          .toBe('no-store');

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expect(revocations.revokeSession)
          .toHaveBeenCalledExactlyOnceWith(
            USER_ID,
            SESSION_ID,
          );

        expect(ownership.belongsToSession)
          .not.toHaveBeenCalled();

        expect(revocations.revokeSessionWithCurrentRefreshHash)
          .not.toHaveBeenCalled();

        expect(refreshWorkflow.refresh)
          .not.toHaveBeenCalled();

        expect(refreshWorkflow.refreshBound)
          .not.toHaveBeenCalled();

        expect(loginWorkflow.login)
          .not.toHaveBeenCalled();
      },
    );

    it('recovers the signed session without a refresh cookie', async () => {
      revocations.revokeSession
        .mockResolvedValueOnce({ kind: 'REVOKED' });

      const response = await recover().expect(204);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(revocations.revokeSession)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
        );
    });

    it('ignores unrelated or malformed refresh cookies', async () => {
      revocations.revokeSession
        .mockResolvedValueOnce({ kind: 'REVOKED' });

      const response = await recover()
        .set('Cookie', `${REFRESH_COOKIE_NAME}=unrelated`)
        .expect(204);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(ownership.belongsToSession)
        .not.toHaveBeenCalled();

      expect(revocations.revokeSession)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
        );
    });

    it('rejects missing signed credentials', async () => {
      const response = await post('session-recovery')
        .set('Cookie', REFRESH_COOKIE)
        .expect(401);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expectNoRecoveryMutation();
    });

    it('rejects malformed signed credentials', async () => {
      await recover('invalid-token').expect(401);

      expectNoRecoveryMutation();
    });

    it('rejects a tampered signed credential', async () => {
      const parts = logoutAccessToken.split('.');

      parts[2] =
        (parts[2][0] === 'A' ? 'B' : 'A') +
        parts[2].slice(1);

      await recover(parts.join('.')).expect(401);

      expectNoRecoveryMutation();
    });

    it('rejects expired signed credentials even with a refresh cookie', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(
        signedLogoutIssuedAtMs + 901_000,
      );

      try {
        const response = await recover()
          .set('Cookie', REFRESH_COOKIE)
          .expect(401);

        expect(response.headers['set-cookie'])
          .toBeUndefined();

        expectNoRecoveryMutation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects an untrusted origin', async () => {
      await post(
        'session-recovery',
        'https://untrusted.example.invalid',
      )
        .set('Authorization', `Bearer ${logoutAccessToken}`)
        .expect(403);

      expectNoRecoveryMutation();
    });

    it('rejects request body session overrides', async () => {
      await recover()
        .send({ sessionId: SESSION_ID })
        .expect(400);

      expectNoRecoveryMutation();
    });

    it('rejects even an empty JSON request body', async () => {
      await recover()
        .send({})
        .expect(400);

      expectNoRecoveryMutation();
    });

    it('rejects query parameter session overrides', async () => {
      await recover()
        .query({ sessionId: SESSION_ID })
        .expect(400);

      expectNoRecoveryMutation();
    });

    it('rejects unauthorized revocation without clearing cookies', async () => {
      revocations.revokeSession
        .mockRejectedValueOnce(new UnauthorizedException());

      const response = await recover()
        .set('Cookie', REFRESH_COOKIE)
        .expect(401);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(revocations.revokeSession)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
        );
    });

    it('returns unavailable when revocation infrastructure fails', async () => {
      revocations.revokeSession
        .mockRejectedValueOnce(
          new Error('Synthetic private infrastructure failure'),
        );

      const response = await recover().expect(503);

      expect(response.headers['set-cookie'])
        .toBeUndefined();

      expect(response.text)
        .not.toContain('Synthetic private infrastructure failure');
    });

    it.each([
      undefined,
      null,
      { kind: 'UNEXPECTED' },
    ])(
      'does not confirm an invalid revocation result',
      async (result) => {
        revocations.revokeSession
          .mockResolvedValueOnce(result);

        const response = await recover().expect(503);

        expect(response.headers['set-cookie'])
          .toBeUndefined();
      },
    );
  });

  describe('Restricted logout signed-token HTTP integration', () => {
    function expireAccessToken(
      elapsedMs = 901_000,
    ): void {
      vi.spyOn(Date, 'now').mockReturnValue(
        signedLogoutIssuedAtMs + elapsedMs,
      );
    }

    function logout(token = logoutAccessToken) {
      return post('logout')
        .set('Authorization', `Bearer ${token}`);
    }

    function expectNoRevocation(): void {
      expect(revocations.revokeSession)
        .not.toHaveBeenCalled();
      expect(revocations.revokeSessionWithCurrentRefreshHash)
        .not.toHaveBeenCalled();
    }

    it('uses ordinary revocation for an unexpired signed token', async () => {
      await logout().expect(204);

      expect(revocations.revokeSession)
        .toHaveBeenCalledExactlyOnceWith(USER_ID, SESSION_ID);

      expect(revocations.revokeSessionWithCurrentRefreshHash)
        .not.toHaveBeenCalled();
    });

    it('uses restricted revocation for an expired signed token and refresh cookie', async () => {
      expireAccessToken();

      try {
        const response = await logout()
          .set('Cookie', REFRESH_COOKIE)
          .expect(204);

        expect(revocations.revokeSession)
          .not.toHaveBeenCalled();

        expect(revocations.revokeSessionWithCurrentRefreshHash)
          .toHaveBeenCalledExactlyOnceWith(
            USER_ID,
            SESSION_ID,
            expect.stringMatching(/^[a-f0-9]{64}$/),
          );

        expect(response.text).toBe('');
        expect(response.headers['set-cookie']).toBeDefined();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects an expired signed token without a refresh cookie', async () => {
      expireAccessToken();

      try {
        await logout().expect(401);
        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects an expired signed token with malformed refresh credentials', async () => {
      expireAccessToken();

      try {
        await logout()
          .set('Cookie', `${REFRESH_COOKIE_NAME}=invalid`)
          .expect(401);

        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects a tampered JWT even with a valid refresh cookie', async () => {
      expireAccessToken();

      try {
        const parts = logoutAccessToken.split('.');
        parts[2] =
          (parts[2][0] === 'A' ? 'B' : 'A') +
          parts[2].slice(1);

        await logout(parts.join('.'))
          .set('Cookie', REFRESH_COOKIE)
          .expect(401);

        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects a signed token older than the restricted logout lifetime', async () => {
      expireAccessToken(30 * 24 * 60 * 60 * 1000 + 1000);

      try {
        await logout()
          .set('Cookie', REFRESH_COOKIE)
          .expect(401);

        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('does not permit expired signed tokens on the protected account endpoint', async () => {
      expireAccessToken();

      try {
        await request(app!.getHttpServer())
          .get(`${BASE}/me`)
          .set('Origin', ORIGIN)
          .set('Authorization', `Bearer ${logoutAccessToken}`)
          .set('Cookie', REFRESH_COOKIE)
          .expect(401);

        expect(accounts.findOwnAccountById)
          .not.toHaveBeenCalled();

        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('rejects an untrusted origin before restricted revocation', async () => {
      expireAccessToken();

      try {
        await post('logout', 'https://untrusted.example.invalid')
          .set('Authorization', `Bearer ${logoutAccessToken}`)
          .set('Cookie', REFRESH_COOKIE)
          .expect(403);

        expectNoRevocation();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('returns unauthorized when restricted transaction authorization fails', async () => {
      expireAccessToken();

      revocations.revokeSessionWithCurrentRefreshHash
        .mockRejectedValueOnce(new UnauthorizedException());

      try {
        await logout()
          .set('Cookie', REFRESH_COOKIE)
          .expect(401);

        expect(revocations.revokeSession)
          .not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('returns unavailable when restricted transaction infrastructure fails', async () => {
      expireAccessToken();

      revocations.revokeSessionWithCurrentRefreshHash
        .mockRejectedValueOnce(new ServiceUnavailableException());

      try {
        await logout()
          .set('Cookie', REFRESH_COOKIE)
          .expect(503);

        expect(revocations.revokeSession)
          .not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });


  describe('Bound refresh signed-token HTTP integration', () => {
    function boundRefresh(token = logoutAccessToken) {
      return post('refresh')
        .set('Authorization', `Bearer ${token}`)
        .set('Cookie', REFRESH_COOKIE);
    }

    function expectNoRotation(): void {
      expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
      expect(signedRefreshRotations.rotate).not.toHaveBeenCalled();
      expect(signedRefreshRotations.rotateBound)
        .not.toHaveBeenCalled();
      expect(revocations.revokeSession).not.toHaveBeenCalled();
    }

    function expireEvidence(elapsedMs = 901_000): void {
      vi.spyOn(Date, 'now').mockReturnValue(
        signedLogoutIssuedAtMs + elapsedMs,
      );
    }

    it('binds a valid signed token to its exact session', async () => {
      const response = await boundRefresh().expect(200);

      expect(signedRefreshRotations.rotateBound)
        .toHaveBeenCalledExactlyOnceWith(
          REFRESH_TOKEN,
          USER_ID,
          SESSION_ID,
        );

      expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
      expect(signedRefreshRotations.rotate).not.toHaveBeenCalled();

      const identity = await app!.get(AccessTokenService)
        .verify(response.body.accessToken);

      expect(identity.userId).toBe(USER_ID);
      expect(identity.sessionId).toBe(SESSION_ID);
      expect(response.body.userId).toBe(USER_ID);
      expect(response.body.refreshToken).toBeUndefined();
      expect(response.body.sessionId).toBeUndefined();
      expect(response.text).not.toContain(ROTATED_TOKEN);
      expect(response.headers['set-cookie']).toBeDefined();
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('accepts expired signed evidence for bound refresh', async () => {
      expireEvidence();

      const response = await boundRefresh().expect(200);

      expect(signedRefreshRotations.rotateBound)
        .toHaveBeenCalledExactlyOnceWith(
          REFRESH_TOKEN,
          USER_ID,
          SESSION_ID,
        );

      expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
      expect(response.body.accessToken).not.toBe(logoutAccessToken);

      const identity = await app!.get(AccessTokenService)
        .verify(response.body.accessToken);

      expect(identity.sessionId).toBe(SESSION_ID);
    });

    it('rejects tampered signed evidence without rotation', async () => {
      expireEvidence();

      const parts = logoutAccessToken.split('.');
      parts[2] =
        (parts[2][0] === 'A' ? 'B' : 'A') +
        parts[2].slice(1);

      const response = await boundRefresh(parts.join('.'))
        .expect(401);

      expectNoRotation();
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('rejects evidence beyond the absolute lifetime', async () => {
      expireEvidence(30 * 86400000 + 1000);

      const response = await boundRefresh().expect(401);

      expectNoRotation();
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('does not grant protected access using expired evidence', async () => {
      expireEvidence();

      await request(app!.getHttpServer())
        .get(`${BASE}/me`)
        .set('Authorization', `Bearer ${logoutAccessToken}`)
        .set('Cookie', REFRESH_COOKIE)
        .expect(401);

      expect(accounts.findOwnAccountById).not.toHaveBeenCalled();
      expectNoRotation();
    });

    it('never falls back when bound rotation rejects the cookie', async () => {
      signedRefreshRotations.rotateBound.mockRejectedValueOnce(
        new UnauthorizedException(),
      );

      const response = await boundRefresh().expect(401);

      expect(signedRefreshRotations.rotateBound)
        .toHaveBeenCalledExactlyOnceWith(
          REFRESH_TOKEN,
          USER_ID,
          SESSION_ID,
        );

      expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
      expect(signedRefreshRotations.rotate).not.toHaveBeenCalled();
      expect(revocations.revokeSession).not.toHaveBeenCalled();
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('sanitizes bound rotation infrastructure failures', async () => {
      signedRefreshRotations.rotateBound.mockRejectedValueOnce(
        new Error('private-bound-rotation-error'),
      );

      const response = await boundRefresh().expect(503);

      expect(response.text)
        .not.toContain('private-bound-rotation-error');

      expect(refreshWorkflow.refresh).not.toHaveBeenCalled();
      expect(signedRefreshRotations.rotate).not.toHaveBeenCalled();
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('rejects an untrusted origin before rotation', async () => {
      await post('refresh', 'https://untrusted.example.invalid')
        .set('Authorization', `Bearer ${logoutAccessToken}`)
        .set('Cookie', REFRESH_COOKIE)
        .expect(403);

      expectNoRotation();
    });

    it('requires a refresh cookie even with valid signed evidence', async () => {
      await post('refresh')
        .set('Authorization', `Bearer ${logoutAccessToken}`)
        .expect(401);

      expectNoRotation();
    });
  });

});

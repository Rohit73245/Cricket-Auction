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
  GoogleAuthenticationWorkflowService,
} from '../workflow/google-authentication-workflow.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

const ROUTE = '/api/v1/auth/google/login';
const ORIGIN = 'http://localhost:4200';
const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');
const COOKIE = 'cricket_auction_google_binding';
const ENROLLMENT_TOKEN = Buffer.alloc(32, 3).toString('base64url');
const ENROLLMENT_BINDING = Buffer.alloc(32, 4).toString('base64url');
const REFRESH_TOKEN = Buffer.alloc(32, 5).toString('base64url');
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const ACCESS_TOKEN = 'synthetic.access.token';
const CREDENTIAL = 'aaa.bbb.ccc';

const BODY = {
  credential: CREDENTIAL,
  nonce: NONCE,
};


describe('Google login HTTP integration', () => {
  let app: INestApplication | undefined;
  let expiresAt: string;

  const authenticate = vi.fn();
  const revokeSession = vi.fn();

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

    revokeSession.mockResolvedValue({
      kind: 'REVOKED',
    });

    forbidden.mockImplementation(() => {
      throw new Error('Unexpected database operation');
    });

    expiresAt = new Date(Date.now() + 300000).toISOString();

    authenticate.mockImplementation(async () => ({
      status: 'REGISTRATION_REQUIRED',
      enrollment: {
        token: ENROLLMENT_TOKEN,
        fullName: 'Google Test User',
        browserBinding: ENROLLMENT_BINDING,
        expiresAt,
        timing: {
          remainingMs: 300000,
          observedAtMs: performance.now(),
        },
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
      .overrideProvider(GoogleAuthenticationWorkflowService)
      .useValue({ authenticate })
      .overrideProvider(SessionRevocationService)
      .useValue({ revokeSession })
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
      .set('Origin', ORIGIN)
      .set('Cookie', `${COOKIE}=${BINDING}`);
  }

  function cookies(response: {
    headers: Record<string, unknown>;
  }): string[] {
    return (response.headers['set-cookie'] ?? []) as string[];
  }

  function authenticatedResult() {
    const createdAt = new Date().toISOString();

    return {
      status: 'AUTHENTICATED',
      session: {
        userId: USER_ID,
        sessionId: SESSION_ID,
        accessToken: ACCESS_TOKEN,
        tokenType: 'Bearer',
        expiresIn: 900,
        refreshToken: REFRESH_TOKEN,
        sessionCreatedAt: createdAt,
        sessionExpiresAt: new Date(
          Date.parse(createdAt) + 30 * 86400000,
        ).toISOString(),
      },
    };
  }

  it('returns only the public enrollment response', async () => {
    const response = await post().send(BODY).expect(200);

    expect(response.body).toEqual({
      status: 'REGISTRATION_REQUIRED',
      token: ENROLLMENT_TOKEN,
      expiresAt,
      fullName: 'Google Test User',
    });

    expect(response.text).not.toContain(ENROLLMENT_BINDING);
    expect(response.text).not.toContain(BINDING);
    expect(response.text).not.toContain(CREDENTIAL);

    expect(authenticate).toHaveBeenCalledExactlyOnceWith(
      CREDENTIAL,
      NONCE,
      BINDING,
    );
  });

  it('issues the protected enrollment binding cookie', async () => {
    const response = await post().send(BODY).expect(200);

    const enrollment = cookies(response).filter(
      cookie => cookie.startsWith(
        'cricket_auction_google_enrollment_binding=',
      ),
    );

    expect(enrollment).toHaveLength(1);
    expect(enrollment[0]).toContain(
      `=${ENROLLMENT_BINDING};`,
    );
    expect(enrollment[0]).toContain('HttpOnly');
    expect(enrollment[0]).toContain('SameSite=Lax');
    expect(enrollment[0]).toContain(
      'Path=/api/v1/auth/google/enrollment;',
    );
    expect(enrollment[0]).not.toMatch(/;\s*Domain=/i);
    expect(enrollment[0]).not.toContain(ENROLLMENT_TOKEN);

    const lifetime = enrollment[0].match(/Max-Age=(\d+)/);
    expect(lifetime).not.toBeNull();
    expect(Number(lifetime![1])).toBeGreaterThan(0);
    expect(Number(lifetime![1])).toBeLessThanOrEqual(300);
  });

  it('does not issue a refresh credential before enrollment', async () => {
    const response = await post().send(BODY).expect(200);

    expect(
      cookies(response).some(cookie =>
        cookie.split('=')[0].includes('refresh'),
      ),
    ).toBe(false);

    expect(response.body).not.toHaveProperty('accessToken');
    expect(response.body).not.toHaveProperty('userId');
  });

  it('returns only approved authenticated response fields', async () => {
    authenticate.mockResolvedValueOnce(authenticatedResult());

    const response = await post().send(BODY).expect(200);

    expect(response.body).toEqual({
      status: 'AUTHENTICATED',
      userId: USER_ID,
      accessToken: ACCESS_TOKEN,
      tokenType: 'Bearer',
      expiresIn: 900,
    });

    expect(response.text).not.toContain(REFRESH_TOKEN);
    expect(response.text).not.toContain(SESSION_ID);
    expect(response.text).not.toContain(BINDING);
  });

  it('issues a protected refresh cookie for an existing account', async () => {
    authenticate.mockResolvedValueOnce(authenticatedResult());

    const response = await post().send(BODY).expect(200);

    const refresh = cookies(response).filter(
      cookie => cookie.includes(`=${REFRESH_TOKEN};`),
    );

    expect(refresh).toHaveLength(1);
    expect(refresh[0]).toContain('HttpOnly');
    expect(refresh[0]).toContain('SameSite=Lax');
    expect(refresh[0]).not.toMatch(/;\s*Domain=/i);
    expect(response.text).not.toContain(REFRESH_TOKEN);
  });

  it.each([
    'synthetic-refresh-token',
    'A'.repeat(42) + 'B',
    REFRESH_TOKEN + '=',
  ])('rejects malformed internal refresh credentials %#', async refreshToken => {
    const result = authenticatedResult();

    authenticate.mockResolvedValueOnce({
      ...result,
      session: {
        ...result.session,
        refreshToken,
      },
    });

    const response = await post().send(BODY).expect(503);

    expect(cookies(response)).toHaveLength(0);
    expect(revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
    expect(response.text).not.toContain(refreshToken);
    expect(response.body).not.toHaveProperty('accessToken');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns no-store and trusted credentialed CORS', async () => {
    const response = await post().send(BODY).expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(
      response.headers['access-control-allow-origin'],
    ).toBe(ORIGIN);
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBe('true');
  });

  it('rejects a missing browser-binding cookie', async () => {
    const response = await request(app!.getHttpServer())
      .post(ROUTE)
      .set('Origin', ORIGIN)
      .send(BODY)
      .expect(401);

    expect(authenticate).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects a malformed browser-binding cookie', async () => {
    const response = await post()
      .set('Cookie', `${COOKIE}=invalid`)
      .send(BODY)
      .expect(401);

    expect(authenticate).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects duplicate browser-binding cookies', async () => {
    const response = await post()
      .set(
        'Cookie',
        `${COOKIE}=${BINDING}; ${COOKIE}=${BINDING}`,
      )
      .send(BODY)
      .expect(401);

    expect(authenticate).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects unexpected query parameters', async () => {
    await post(`${ROUTE}?redirect=invalid`)
      .send(BODY)
      .expect(400);

    expect(authenticate).not.toHaveBeenCalled();
  });

  it('rejects an authorization header', async () => {
    await post()
      .set('Authorization', 'Bearer synthetic-token')
      .send(BODY)
      .expect(400);

    expect(authenticate).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected authentication failures', async () => {
    authenticate.mockRejectedValueOnce(
      new Error('private-google-internal-error'),
    );

    const response = await post().send(BODY).expect(503);

    expect(response.text).not.toContain(
      'private-google-internal-error',
    );
    expect(response.text).not.toContain(CREDENTIAL);
    expect(response.text).not.toContain(BINDING);
    expect(cookies(response)).toHaveLength(0);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});

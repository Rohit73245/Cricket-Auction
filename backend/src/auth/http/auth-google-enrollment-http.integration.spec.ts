import 'reflect-metadata';

import type { INestApplication } from '@nestjs/common';
import {
  UnauthorizedException,
  ConflictException,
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
  GoogleEnrollmentWorkflowService,
} from '../workflow/google-enrollment-workflow.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

const ROUTE = '/api/v1/auth/google/enrollment';
const ORIGIN = 'http://localhost:4200';
const TOKEN = Buffer.alloc(32, 3).toString('base64url');
const BINDING = Buffer.alloc(32, 4).toString('base64url');
const REFRESH_TOKEN = Buffer.alloc(32, 5).toString('base64url');
const COOKIE = 'cricket_auction_google_enrollment_binding';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const ACCESS_TOKEN = 'synthetic.access.token';

const BODY = {
  token: TOKEN,
  fullName: 'Synthetic Player',
  username: 'synthetic_player',
};

describe('Google enrollment HTTP integration', () => {
  let app: INestApplication | undefined;

  const complete = vi.fn();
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

    forbidden.mockImplementation(() => {
      throw new Error('Unexpected database operation');
    });

    complete.mockImplementation(async () => enrolledResult());
    revokeSession.mockResolvedValue(undefined);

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
      .overrideProvider(GoogleEnrollmentWorkflowService)
      .useValue({ complete })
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

  function enrolledResult(emailVerified = true) {
    const createdAt = new Date().toISOString();

    return {
      account: {
        id: USER_ID,
        fullName: BODY.fullName,
        username: BODY.username,
        email: 'synthetic@example.com',
        emailVerified,
        createdAt,
        updatedAt: createdAt,
        privateField: 'internal-account-value',
      },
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

  it('returns the approved account and session response', async () => {
    const result = enrolledResult();
    complete.mockResolvedValueOnce(result);

    const response = await post().send(BODY).expect(201);

    expect(response.body).toEqual({
      status: 'AUTHENTICATED',
      account: {
        id: USER_ID,
        fullName: BODY.fullName,
        username: BODY.username,
        email: result.account.email,
        emailVerified: true,
        createdAt: result.account.createdAt,
        updatedAt: result.account.updatedAt,
      },
      userId: USER_ID,
      accessToken: ACCESS_TOKEN,
      tokenType: 'Bearer',
      expiresIn: 900,
    });

    expect(complete).toHaveBeenCalledExactlyOnceWith(
      TOKEN,
      BINDING,
      BODY.fullName,
      BODY.username,
    );

    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('does not expose internal credentials or account fields', async () => {
    const response = await post().send(BODY).expect(201);

    for (const secret of [
      TOKEN,
      BINDING,
      REFRESH_TOKEN,
      SESSION_ID,
      'internal-account-value',
    ]) {
      expect(response.text).not.toContain(secret);
    }

    expect(response.body.account).not.toHaveProperty('privateField');
  });

  it('preserves the unverified email status', async () => {
    complete.mockResolvedValueOnce(enrolledResult(false));

    const response = await post().send(BODY).expect(201);

    expect(response.body.account.emailVerified).toBe(false);
  });

  it('issues a protected refresh cookie', async () => {
    const response = await post().send(BODY).expect(201);

    const refresh = cookies(response).filter(
      cookie => cookie.includes(`=${REFRESH_TOKEN};`),
    );

    expect(refresh).toHaveLength(1);
    expect(refresh[0]).toContain('HttpOnly');
    expect(refresh[0]).toContain('SameSite=Lax');
    expect(refresh[0]).not.toMatch(/;\s*Domain=/i);
    expect(response.text).not.toContain(REFRESH_TOKEN);
  });

  it('returns no-store and trusted credentialed CORS', async () => {
    const response = await post().send(BODY).expect(201);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(
      response.headers['access-control-allow-origin'],
    ).toBe(ORIGIN);
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBe('true');
  });

  it('rejects a missing enrollment binding', async () => {
    const response = await request(app!.getHttpServer())
      .post(ROUTE)
      .set('Origin', ORIGIN)
      .send(BODY)
      .expect(401);

    expect(complete).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects a malformed enrollment binding', async () => {
    const response = await post()
      .set('Cookie', `${COOKIE}=invalid`)
      .send(BODY)
      .expect(401);

    expect(complete).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects duplicate enrollment bindings', async () => {
    const response = await post()
      .set(
        'Cookie',
        `${COOKIE}=${BINDING}; ${COOKIE}=${BINDING}`,
      )
      .send(BODY)
      .expect(401);

    expect(complete).not.toHaveBeenCalled();
    expect(cookies(response)).toHaveLength(0);
  });

  it('rejects identical enrollment token and binding', async () => {
    await post()
      .set('Cookie', `${COOKIE}=${TOKEN}`)
      .send(BODY)
      .expect(401);

    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects unexpected query parameters', async () => {
    await post(`${ROUTE}?redirect=invalid`)
      .send(BODY)
      .expect(400);

    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects an authorization header', async () => {
    await post()
      .set('Authorization', 'Bearer synthetic-token')
      .send(BODY)
      .expect(400);

    expect(complete).not.toHaveBeenCalled();
  });

  it('sanitizes expired or consumed enrollment failures', async () => {
    complete.mockRejectedValueOnce(
      new UnauthorizedException('private-enrollment-error'),
    );

    const response = await post().send(BODY).expect(401);

    expect(response.text).not.toContain('private-enrollment-error');
    expect(response.text).not.toContain(TOKEN);
    expect(cookies(response)).toHaveLength(0);
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('sanitizes account creation conflicts', async () => {
    complete.mockRejectedValueOnce(
      new ConflictException('private-conflict-details'),
    );

    const response = await post().send(BODY).expect(409);

    expect(response.text).not.toContain('private-conflict-details');
    expect(cookies(response)).toHaveLength(0);
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected workflow failures', async () => {
    complete.mockRejectedValueOnce(
      new Error('private-workflow-error'),
    );

    const response = await post().send(BODY).expect(503);

    expect(response.text).not.toContain('private-workflow-error');
    expect(response.text).not.toContain(BINDING);
    expect(cookies(response)).toHaveLength(0);
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('rejects mismatched account and session identities', async () => {
    const result = enrolledResult();
    result.session.userId = OTHER_ID;

    complete.mockResolvedValueOnce(result);

    const response = await post().send(BODY).expect(503);

    expect(cookies(response)).toHaveLength(0);
    expect(response.text).not.toContain(ACCESS_TOKEN);
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('rejects malformed refresh credentials and compensates the new session', async () => {
    const result = enrolledResult();
    result.session.refreshToken = 'invalid-refresh-token';

    complete.mockResolvedValueOnce(result);

    const response = await post().send(BODY).expect(503);

    expect(cookies(response)).toHaveLength(0);
    expect(response.text).not.toContain(ACCESS_TOKEN);
    expect(response.text).not.toContain('invalid-refresh-token');

    expect(revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('compensates only the new session after actual cookie expiry failure', async () => {
    const result = enrolledResult();

    result.session.sessionExpiresAt = new Date(
      Date.now() - 60000,
    ).toISOString();

    complete.mockResolvedValueOnce(result);

    const response = await post().send(BODY).expect(503);

    expect(cookies(response)).toHaveLength(0);
    expect(response.text).not.toContain(ACCESS_TOKEN);
    expect(response.text).not.toContain(REFRESH_TOKEN);
    expect(response.text).not.toContain('Refresh session has expired.');

    expect(revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('rejects a noncanonical 43-character refresh token', async () => {
    const result = enrolledResult();

    result.session.refreshToken =
      REFRESH_TOKEN.slice(0, -1) + 'B';

    complete.mockResolvedValueOnce(result);

    const response = await post().send(BODY).expect(503);

    expect(cookies(response)).toHaveLength(0);
    expect(response.text).not.toContain(ACCESS_TOKEN);
    expect(response.text).not.toContain(
      result.session.refreshToken,
    );

    expect(revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });
});

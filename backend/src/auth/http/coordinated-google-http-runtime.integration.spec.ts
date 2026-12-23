import 'reflect-metadata';

import {
  type INestApplication,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';
import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';
import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpGoogleAuthenticationController,
} from './coordinated-http-google-authentication.controller.js';

import {
  CoordinatedHttpGoogleAuthenticationService,
} from './coordinated-http-google-authentication.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  CoordinatedGoogleAuthenticationWorkflowService,
  CoordinatedGoogleEnrollmentWorkflowService,
} from '../workflow/coordinated-google-authentication-workflow.service.js';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { AuthOriginGuard } from './auth-origin.guard.js';

const base = '/api/v1/auth/coordinated/google';

describe('Coordinated Google HTTP runtime', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function fixture() {
    const generator = new BrowserContextCredentialService();

    const context = generator.generate();
    const operation = generator.generate();
    const challenge = generator.generate();
    const enrollmentBinding = generator.generate();
    const recovery = generator.generate();
    const refresh = generator.generate();

    const nonce = generator.generate().credential;
    const token = generator.generate().credential;

    const session = {
      userId: randomUUID(),
      sessionId: randomUUID(),
      accessToken: 'synthetic-access-token',
      tokenType: 'Bearer' as const,
      expiresIn: 900,
      refreshToken: refresh.credential,
      refreshCookieSlot: refresh.cookieSlot,
      sessionCreatedAt: new Date().toISOString(),
      sessionExpiresAt:
        new Date(Date.now() + 2592000000).toISOString(),
      refreshGeneration: 0n,
      contextRevision: 2n,
    };

    const handoff = {
      operationId: randomUUID(),
      recoveryCookieSlot: recovery.cookieSlot,
      recoveryCredential: recovery.credential,
      operationExpiresAt:
        new Date(Date.now() + 86400000).toISOString(),
      enrollmentCookieSlot: enrollmentBinding.cookieSlot,
      enrollmentExpiresAt:
        new Date(Date.now() + 300000).toISOString(),
      browserBinding: enrollmentBinding.credential,
      token,
      fullName: 'Synthetic User',
    };

    const authentication = {
      authenticate: vi.fn().mockResolvedValue({
        status: 'AUTHENTICATED',
        session,
      }),
    };

    const enrollment = {
      complete: vi.fn().mockResolvedValue(session),
      continueSession: vi.fn().mockResolvedValue(session),
    };

    const module = await Test.createTestingModule({
      imports: [AuthRateLimitModule],
      controllers: [
        CoordinatedHttpGoogleAuthenticationController,
      ],
      providers: [
        CoordinatedHttpGoogleAuthenticationService,
        CoordinatedHttpCredentialService,
        CoordinatedCredentialCookieService,
        {
          provide: AUTH_CONFIG,
          useValue: { cookie: { secure: true } },
        },
        {
          provide: CoordinatedGoogleAuthenticationWorkflowService,
          useValue: authentication,
        },
        {
          provide: CoordinatedGoogleEnrollmentWorkflowService,
          useValue: enrollment,
        },
      ],
    })
      .overrideGuard(AuthOriginGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    const common = {
      contextSlot: context.cookieSlot,
      contextRevision: '1',
      operationSlot: operation.cookieSlot,
    };

    const login = {
      ...common,
      challengeSlot: challenge.cookieSlot,
      nonce,
      credential: 'synthetic-google-credential',
    };

    const completion = {
      ...common,
      enrollmentSlot: enrollmentBinding.cookieSlot,
      token,
      fullName: 'Synthetic User',
      username: 'synthetic_user',
    };

    const cookie = (
      kind: string,
      value: ReturnType<typeof generator.generate>,
    ) =>
      'cricket_auction_' + kind + '_' +
      value.cookieSlot + '=' + value.credential;

    const commonCookies = [
      cookie('context', context),
      cookie('operation', operation),
    ].join('; ');

    const loginCookies =
      commonCookies + '; ' + cookie('challenge', challenge);

    const enrollmentCookies =
      commonCookies + '; ' +
      cookie('enrollment', enrollmentBinding);

    const send = (
      path: string,
      body: object,
      cookies: string,
    ) =>
      request(app!.getHttpServer())
        .post(base + path)
        .set('Cookie', cookies)
        .send(body);

    return {
      context, operation, challenge, enrollmentBinding,
      recovery, refresh, session, handoff,
      authentication, enrollment, common, login,
      completion, commonCookies, loginCookies,
      enrollmentCookies, send,
    };
  }

  function verifyCookies(
    response: { headers: Record<string, unknown> },
    names: string[],
  ) {
    const cookies = response.headers['set-cookie'] as string[];

    expect(cookies).toHaveLength(names.length);

    for (const name of names) {
      const value = cookies.find(
        cookie => cookie.startsWith(name + '='),
      );

      expect(value).toBeDefined();
      expect(value).toContain('HttpOnly');
      expect(value).toContain('Secure');
      expect(value).toContain('SameSite=Lax');
      expect(value).toContain('Path=/api/v1/auth');
    }
  }

  it('delivers an authenticated Google session', async () => {
    const f = await fixture();

    const res = await f.send(
      '/login', f.login, f.loginCookies,
    ).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');

    expect(res.body).toEqual({
      status: 'AUTHENTICATED',
      session: {
        userId: f.session.userId,
        sessionId: f.session.sessionId,
        accessToken: f.session.accessToken,
        tokenType: 'Bearer',
        expiresIn: 900,
        sessionCreatedAt: f.session.sessionCreatedAt,
        sessionExpiresAt: f.session.sessionExpiresAt,
        refreshCookieSlot: f.refresh.cookieSlot,
        refreshGeneration: '0',
        contextRevision: '2',
      },
    });

    verifyCookies(res, [
      'cricket_auction_refresh_' + f.refresh.cookieSlot,
      'cricket_auction_context_' + f.context.cookieSlot,
    ]);

    expect(res.text).not.toContain(f.refresh.credential);
    expect(res.text).not.toContain(f.context.credential);
    expect(res.text).not.toContain(f.operation.credential);
    expect(res.text).not.toContain(f.challenge.credential);

    expect(f.authentication.authenticate)
      .toHaveBeenCalledExactlyOnceWith(
        f.login.credential,
        f.login.nonce,
        f.challenge.credential,
        f.challenge.cookieSlot,
        {
          context: {
            cookieSlot: f.context.cookieSlot,
            credential: f.context.credential,
            expectedRevision: 1n,
          },
          recoveryCookieSlot: f.operation.cookieSlot,
          recoveryCredential: f.operation.credential,
          expectedKind: 'GOOGLE_LOGIN',
        },
      );
  });

  it('delivers an enrollment handoff with isolated cookies', async () => {
    const f = await fixture();

    f.authentication.authenticate.mockResolvedValueOnce({
      status: 'REGISTRATION_REQUIRED',
      enrollment: f.handoff,
    });

    const res = await f.send(
      '/login', f.login, f.loginCookies,
    ).expect(200);

    expect(res.body).toEqual({
      status: 'REGISTRATION_REQUIRED',
      enrollment: {
        operationId: f.handoff.operationId,
        operationSlot: f.recovery.cookieSlot,
        operationExpiresAt: f.handoff.operationExpiresAt,
        enrollmentSlot: f.enrollmentBinding.cookieSlot,
        enrollmentExpiresAt: f.handoff.enrollmentExpiresAt,
        token: f.handoff.token,
        fullName: f.handoff.fullName,
      },
    });

    verifyCookies(res, [
      'cricket_auction_operation_' + f.recovery.cookieSlot,
      'cricket_auction_enrollment_' +
        f.enrollmentBinding.cookieSlot,
    ]);

    expect(res.text).not.toContain(f.recovery.credential);
    expect(res.text).not.toContain(
      f.enrollmentBinding.credential,
    );
  });

  it('completes enrollment with its dedicated proof', async () => {
    const f = await fixture();

    const res = await f.send(
      '/enrollment', f.completion, f.enrollmentCookies,
    ).expect(200);

    expect(res.body.sessionId).toBe(f.session.sessionId);
    expect(res.body.contextRevision).toBe('2');

    expect(f.enrollment.complete)
      .toHaveBeenCalledExactlyOnceWith(
        f.completion.token,
        f.enrollmentBinding.credential,
        f.completion.fullName,
        f.completion.username,
        f.enrollmentBinding.cookieSlot,
        expect.objectContaining({
          expectedKind: 'GOOGLE_ENROLLMENT',
          recoveryCookieSlot: f.operation.cookieSlot,
        }),
      );

    expect(f.enrollment.continueSession)
      .not.toHaveBeenCalled();

    verifyCookies(res, [
      'cricket_auction_refresh_' + f.refresh.cookieSlot,
      'cricket_auction_context_' + f.context.cookieSlot,
    ]);
  });

  it('continues enrollment without its original token or cookie', async () => {
    const f = await fixture();

    const res = await f.send(
      '/enrollment/continue',
      f.common,
      f.commonCookies,
    ).expect(200);

    expect(res.body.sessionId).toBe(f.session.sessionId);

    expect(f.enrollment.continueSession)
      .toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          expectedKind: 'GOOGLE_ENROLLMENT',
        }),
      );

    expect(f.enrollment.complete).not.toHaveBeenCalled();
    expect(res.text).not.toContain(f.refresh.credential);
  });

  it.each([
    '/login',
    '/enrollment',
    '/enrollment/continue',
  ])('rejects missing cookies on %s', async path => {
    const f = await fixture();

    const body = path === '/login'
      ? f.login
      : path === '/enrollment'
        ? f.completion
        : f.common;

    const res = await f.send(path, body, '').expect(401);

    expect(res.headers['set-cookie']).toBeUndefined();
    expect(f.authentication.authenticate).not.toHaveBeenCalled();
    expect(f.enrollment.complete).not.toHaveBeenCalled();
    expect(f.enrollment.continueSession).not.toHaveBeenCalled();
  });

  it('rejects missing challenge binding', async () => {
    const f = await fixture();

    await f.send(
      '/login', f.login, f.commonCookies,
    ).expect(401);

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
  });

  it('rejects missing enrollment binding', async () => {
    const f = await fixture();

    await f.send(
      '/enrollment', f.completion, f.commonCookies,
    ).expect(401);

    expect(f.enrollment.complete).not.toHaveBeenCalled();
  });

  it('rejects duplicate challenge cookies', async () => {
    const f = await fixture();

    const duplicate =
      'cricket_auction_challenge_' +
      f.challenge.cookieSlot + '=' + f.challenge.credential;

    await f.send(
      '/login', f.login, f.loginCookies + '; ' + duplicate,
    ).expect(401);

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
  });

  it.each(['01', '-1', '1.5', 'invalid'])(
    'rejects invalid revision %s',
    async contextRevision => {
      const f = await fixture();

      await f.send(
        '/login',
        { ...f.login, contextRevision },
        f.loginCookies,
      ).expect(400);

      expect(f.authentication.authenticate)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    '/login',
    '/enrollment',
    '/enrollment/continue',
  ])('rejects extra body fields on %s', async path => {
    const f = await fixture();

    const body = path === '/login'
      ? f.login
      : path === '/enrollment'
        ? f.completion
        : f.common;

    await f.send(
      path,
      { ...body, unexpected: 'value' },
      f.loginCookies,
    ).expect(400);

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
    expect(f.enrollment.complete).not.toHaveBeenCalled();
    expect(f.enrollment.continueSession).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = await fixture();

    await f.send(
      '/login?unexpected=value',
      f.login,
      f.loginCookies,
    ).expect(400);

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
  });

  it('rejects authorization header substitution', async () => {
    const f = await fixture();

    await f.send('/login', f.login, f.loginCookies)
      .set('Authorization', 'Bearer synthetic-token')
      .expect(400);

    expect(f.authentication.authenticate).not.toHaveBeenCalled();
  });

  it.each([
    [401, UnauthorizedException],
    [409, ConflictException],
    [503, ServiceUnavailableException],
  ] as const)(
    'preserves workflow failure status %s without cookies',
    async (status, ErrorType) => {
      const f = await fixture();

      f.authentication.authenticate.mockRejectedValueOnce(
        new ErrorType('Authentication unavailable'),
      );

      const res = await f.send(
        '/login', f.login, f.loginCookies,
      ).expect(status);

      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.text).not.toContain(f.refresh.credential);
    },
  );

  it('preserves enrollment recovery after session failure', async () => {
    const f = await fixture();

    f.enrollment.complete.mockRejectedValueOnce(
      new ServiceUnavailableException(),
    );

    const failed = await f.send(
      '/enrollment', f.completion, f.enrollmentCookies,
    ).expect(503);

    expect(failed.headers['set-cookie']).toBeUndefined();

    await f.send(
      '/enrollment/continue', f.common, f.commonCookies,
    ).expect(200);

    expect(f.enrollment.complete).toHaveBeenCalledTimes(1);
    expect(f.enrollment.continueSession).toHaveBeenCalledTimes(1);
  });
});

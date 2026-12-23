import { CoordinatedSessionInspectionService } from '../session/coordinated-session-inspection.service.js';
import { CoordinatedHttpSessionInspectionController } from './coordinated-http-session-inspection.controller.js';
import { CoordinatedRevocationService } from '../session/coordinated-revocation.service.js';
import { CoordinatedHttpRevocationReconciliationController } from './coordinated-http-revocation-reconciliation.controller.js';
import { AuthenticatedSessionService } from './authenticated-session.service.js';
import { CoordinatedHttpLogoutController } from './coordinated-http-logout.controller.js';
import { CoordinatedHttpLogoutService } from './coordinated-http-logout.service.js';
import { CoordinatedDurableLogoutService } from '../session/coordinated-durable-logout.service.js';
import { AuthLogoutStatusService } from '../operation/auth-logout-status.service.js';
import { AuthOperationStatusService } from '../operation/auth-operation-status.service.js';
import { CoordinatedHttpStatusService } from './coordinated-http-status.service.js';
import { CoordinatedHttpStatusController } from './coordinated-http-status.controller.js';

import { AuthLostResponseRecoveryService } from '../operation/auth-lost-response-recovery.service.js';
import { AuthSessionAcknowledgementService } from '../operation/auth-session-acknowledgement.service.js';
import { CoordinatedHttpRecoveryService } from './coordinated-http-recovery.service.js';
import { CoordinatedHttpRecoveryController } from './coordinated-http-recovery.controller.js';

import { CoordinatedRefreshService } from '../session/coordinated-refresh.service.js';
import { CoordinatedRefreshWorkflowService } from '../workflow/coordinated-refresh-workflow.service.js';
import { CoordinatedHttpRefreshService } from './coordinated-http-refresh.service.js';
import { CoordinatedHttpRefreshController } from './coordinated-http-refresh.controller.js';

import { GoogleChallengeIssuanceService } from '../google/google-challenge-issuance.service.js';
import { GoogleChallengeAcknowledgementService } from '../google/google-challenge-acknowledgement.service.js';
import { CoordinatedHttpGoogleChallengeService } from './coordinated-http-google-challenge.service.js';
import { CoordinatedHttpGoogleChallengeController } from './coordinated-http-google-challenge.controller.js';
import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';
import { AccountLoginRateLimitModule } from '../rate-limit/account-login-rate-limit.module.js';
import { AccountLookupService } from '../account/account-lookup.service.js';
import { PasswordHashService } from '../password/password-hash.service.js';
import { DummyPasswordVerificationService } from '../workflow/dummy-password-verification.service.js';
import { SessionCreationService } from '../session/session-creation.service.js';
import { AccessTokenService } from '../jwt/access-token.service.js';
import { AccountLoginReservationService } from '../rate-limit/account-login-reservation.service.js';
import { AccountLoginFailureService } from '../rate-limit/account-login-failure.service.js';
import { AccountLoginReleaseService } from '../rate-limit/account-login-release.service.js';
import { CoordinatedLoginWorkflowService } from '../workflow/coordinated-login-workflow.service.js';
import { CoordinatedHttpLoginService } from './coordinated-http-login.service.js';
import { CoordinatedHttpLoginController } from './coordinated-http-login.controller.js';

import 'reflect-metadata';

import { CoordinatedHttpGoogleAuthenticationController } from './coordinated-http-google-authentication.controller.js';
import { CoordinatedHttpGoogleAuthenticationService } from './coordinated-http-google-authentication.service.js';
import {
  CoordinatedGoogleAuthenticationWorkflowService,
  CoordinatedGoogleEnrollmentWorkflowService,
} from '../workflow/coordinated-google-authentication-workflow.service.js';
import { CoordinatedGoogleChallengeConsumptionService } from '../google/coordinated-google-challenge-consumption.service.js';
import { CoordinatedGoogleChallengePreflightService } from '../google/coordinated-google-challenge-preflight.service.js';
import { CoordinatedGoogleEnrollmentHandoffService } from '../google/coordinated-google-enrollment-handoff.service.js';
import { CoordinatedGoogleEnrollmentCompletionService } from '../google/coordinated-google-enrollment-completion.service.js';

import { type INestApplication } from '@nestjs/common';

import { Test } from '@nestjs/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import request from 'supertest';
import cookieParser from 'cookie-parser';

import { PrismaService } from '../../prisma.service.js';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { BrowserContextPersistenceService } from '../browser-context/browser-context-persistence.service.js';

import { AuthOperationPersistenceService } from '../operation/auth-operation-persistence.service.js';

import { CoordinatedCredentialCookieService } from '../cookies/coordinated-credential-cookie.service.js';

import { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';

import { CoordinatedHttpContextService } from './coordinated-http-context.service.js';

import { CoordinatedHttpContextController } from './coordinated-http-context.controller.js';

import { CoordinatedHttpModule } from './coordinated-http.module.js';

import { AuthOriginGuard } from './auth-origin.guard.js';

import { AuthRateLimitGuard } from '../rate-limit/auth-rate-limit.guard.js';

import { createAuthJsonRoutesMiddleware } from '../validation/auth-json-routes.middleware.js';

import { authNoStoreMiddleware } from './auth-no-store.middleware.js';

const prefix = '/api/v1/auth/coordinated/';

const generator = new BrowserContextCredentialService();

describe('Coordinated HTTP module integration', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  function builder() {
    return Test.createTestingModule({
      imports: [CoordinatedHttpModule],
    })
      .overrideProvider(PrismaService)
      .useValue(Object.freeze({}))
      .overrideProvider(AUTH_CONFIG)
      .useValue({
        frontendOrigin: 'http://localhost:4200',
        google: {
          clientId: 'synthetic.apps.googleusercontent.com',
        },
        cookie: { secure: false },
        jwt: {
          secret: 'ab'.repeat(32),
          issuer: 'cricket-auction-test',
          audience: 'cricket-auction-test-client',
          accessTokenTtlSeconds: 900,
        },
      });
  }

  it('resolves the complete production dependency graph', async () => {
    const module = await builder().compile();

    try {
      for (const provider of [
        CoordinatedRevocationService,
        CoordinatedSessionInspectionService,
        CoordinatedHttpSessionInspectionController,
        CoordinatedHttpRevocationReconciliationController,
        CoordinatedHttpLogoutController,
        CoordinatedHttpLogoutService,
        CoordinatedDurableLogoutService,
        AuthLogoutStatusService,

        AuthOperationStatusService,
        CoordinatedHttpStatusService,
        CoordinatedHttpStatusController,
        AuthLostResponseRecoveryService,
        AuthSessionAcknowledgementService,
        CoordinatedHttpRecoveryService,
        CoordinatedHttpRecoveryController,
        CoordinatedRefreshService,
        CoordinatedRefreshWorkflowService,
        CoordinatedHttpRefreshService,
        CoordinatedHttpRefreshController,
        CoordinatedHttpGoogleAuthenticationController,
        CoordinatedHttpGoogleAuthenticationService,
        CoordinatedGoogleAuthenticationWorkflowService,
        CoordinatedGoogleEnrollmentWorkflowService,
        CoordinatedGoogleChallengeConsumptionService,
        CoordinatedGoogleChallengePreflightService,
        CoordinatedGoogleEnrollmentHandoffService,
        CoordinatedGoogleEnrollmentCompletionService,
        BrowserContextCredentialService,
        BrowserContextPersistenceService,
        AuthOperationPersistenceService,
        CoordinatedCredentialCookieService,
        CoordinatedHttpCredentialService,
        CoordinatedHttpContextService,
        CoordinatedHttpContextController,
        CoordinatedHttpGoogleChallengeController,
        CoordinatedHttpGoogleChallengeService,
        GoogleChallengeIssuanceService,
        GoogleChallengeAcknowledgementService,
        CoordinatedHttpLoginController,
        CoordinatedHttpLoginService,
        CoordinatedLoginWorkflowService,
        DummyPasswordVerificationService,
        AuthOriginGuard,
        AuthRateLimitGuard,
      ]) {
        expect(module.get(provider)).toBeInstanceOf(provider);
      }
    } finally {
      await module.close();
    }
  });

  async function createApplication(realOrigin = false) {
    const context = generator.generate();
    const operation = generator.generate();

    const expiresAt = new Date(Date.now() + 600000);

    const operationId = 'f542ad29-0f5d-4a23-9504-187e56dd1450';

    const contexts = {
      prepare: vi.fn().mockResolvedValue({
        id: 'context-test',
        credential: context.credential,
        cookieSlot: context.cookieSlot,
        expiresAt,
      }),

      confirm: vi.fn().mockResolvedValue({
        id: 'context-test',
        cookieSlot: context.cookieSlot,
        revision: 1n,
        expiresAt,
      }),
    };

    const operations = {
      prepare: vi.fn().mockResolvedValue({
        id: operationId,
        kind: 'EMAIL_LOGIN',
        recoveryCredential: operation.credential,
        recoveryCookieSlot: operation.cookieSlot,
        expiresAt,
      }),

      confirmCredential: vi.fn().mockResolvedValue({
        id: operationId,
        confirmed: true,
      }),
    };

    const refresh = generator.generate();

    const sessionCreatedAt = new Date();

    const sessionExpiresAt = new Date(
      sessionCreatedAt.getTime() + 30 * 24 * 60 * 60 * 1000,
    );

    const loginResult = Object.freeze({
      userId: 'd542ad29-0f5d-4a23-9504-187e56dd1450',
      sessionId: 'e542ad29-0f5d-4a23-9504-187e56dd1450',
      accessToken: 'synthetic-access-token',
      tokenType: 'Bearer' as const,
      expiresIn: 900,
      sessionCreatedAt: sessionCreatedAt.toISOString(),
      sessionExpiresAt: sessionExpiresAt.toISOString(),
      refreshToken: refresh.credential,
      refreshCookieSlot: refresh.cookieSlot,
      refreshGeneration: 0n,
      contextRevision: 2n,
    });

    const loginWorkflow = {
      login: vi.fn().mockResolvedValue(loginResult),
    };

    const challenge = generator.generate();
    const nonce = generator.generate().credential;

    const challengeResult = {
      operationId,
      cookieSlot: challenge.cookieSlot,
      nonce,
      browserBinding: challenge.credential,
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      timing: {
        remainingMs: 300000,
        observedAtMs: performance.now(),
      },
    };

    const challengeIssuance = {
      issueCoordinated: vi.fn().mockResolvedValue(challengeResult),
    };

    const challengeAcknowledgement = {
      acknowledge: vi.fn().mockResolvedValue({
        acknowledged: true,
      }),
    };

    const rotatedRefresh = generator.generate();

    const rotationResult = Object.freeze({
      ...loginResult,
      refreshToken: rotatedRefresh.credential,
      refreshCookieSlot: rotatedRefresh.cookieSlot,
      refreshGeneration: 1n,
    });

    const refreshWorkflow = {
      refresh: vi.fn().mockResolvedValue(rotationResult),
      restore: vi.fn().mockResolvedValue(rotationResult),
    };

    const recovery = {
      recoverWithAuthoritativeCookie: vi.fn(
        async (_proof: unknown, reader: (slot: string) => string | null) => ({
          outcome:
            reader(refresh.cookieSlot) === null
              ? 'RECOVERED'
              : 'ACKNOWLEDGEMENT_REQUIRED',
          contextRevision: 3n,
          internalSecret: 'hidden-recovery-secret',
        }),
      ),
    };

    const acknowledgement = {
      acknowledgeWithAuthoritativeCookie: vi.fn(
        async (_proof: unknown, reader: (slot: string) => string | null) => ({
          acknowledged: true,
          outcome: reader(refresh.cookieSlot) === null ? 'REVOKED' : 'SESSION',
          internalSecret: 'hidden-ack-secret',
        }),
      ),
    };

    const operationStatus = {
      finalizeEmailLoginFailure: vi.fn().mockResolvedValue({
        outcome: 'FAILED',
        contextRevision: 1n,
        internalSecret: 'hidden-failure-secret',
      }),
      status: vi.fn().mockResolvedValue({
        outcome: 'SESSION_COMMITTED',
        contextRevision: 2n,
        originalRevision: 1n,
        internalSecret: 'hidden-status-secret',
      }),
    };

    const configured = builder()
      .overrideProvider(AuthOperationStatusService)
      .useValue(operationStatus)
      .overrideProvider(AuthLostResponseRecoveryService)
      .useValue(recovery)
      .overrideProvider(AuthSessionAcknowledgementService)
      .useValue(acknowledgement)
      .overrideProvider(CoordinatedRefreshWorkflowService)
      .useValue(refreshWorkflow)
      .overrideProvider(GoogleChallengeIssuanceService)
      .useValue(challengeIssuance)
      .overrideProvider(GoogleChallengeAcknowledgementService)
      .useValue(challengeAcknowledgement)
      .overrideProvider(CoordinatedLoginWorkflowService)
      .useValue(loginWorkflow)
      .overrideProvider(BrowserContextPersistenceService)
      .useValue(contexts)
      .overrideProvider(AuthOperationPersistenceService)
      .useValue(operations);

    if (!realOrigin) {
      configured
        .overrideGuard(AuthOriginGuard)
        .useValue({ canActivate: () => true });
    }

    const module = await configured.compile();

    app = module.createNestApplication({
      logger: false,
    });

    app.setGlobalPrefix('api/v1');

    app.use(authNoStoreMiddleware);
    app.use(cookieParser());
    app.use(createAuthJsonRoutesMiddleware());

    await app.init();

    return {
      server: app.getHttpServer(),
      context,
      operation,
      operationId,
      contexts,
      operations,
      refresh,
      loginResult,
      loginWorkflow,
      challenge,
      challengeResult,
      challengeIssuance,
      challengeAcknowledgement,
      rotatedRefresh,
      rotationResult,
      refreshWorkflow,

      recovery,
      acknowledgement,
      operationStatus,
      accessTokens: module.get(AccessTokenService),
    };
  }

  it('completes all four HTTP preparation and confirmation endpoints', async () => {
    const f = await createApplication();

    const agent = request.agent(f.server);

    const prepared = await agent
      .post(prefix + 'context/prepare')
      .send({})
      .expect(200);

    expect(prepared.body.contextSlot).toBe(f.context.cookieSlot);

    expect(prepared.body.contextRevision).toBe('0');

    expect(prepared.headers['cache-control']).toBe('no-store');

    const contextCookies = prepared.headers['set-cookie'];

    expect(String(contextCookies)).toContain('HttpOnly');

    expect(String(contextCookies)).toContain('SameSite=Lax');

    expect(String(contextCookies)).toContain('Path=/api/v1/auth');

    expect(JSON.stringify(prepared.body)).not.toContain(f.context.credential);

    const confirmed = await agent
      .post(prefix + 'context/confirm')
      .send({
        contextSlot: f.context.cookieSlot,
      })
      .expect(200);

    expect(confirmed.body.contextRevision).toBe('1');

    expect(f.contexts.confirm).toHaveBeenCalledExactlyOnceWith(
      f.context.cookieSlot,
      f.context.credential,
    );

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '1',
      kind: 'EMAIL_LOGIN',
    };

    const operation = await agent
      .post(prefix + 'operation/prepare')
      .send(body)
      .expect(200);

    expect(operation.body.operationId).toBe(f.operationId);

    expect(operation.body.operationSlot).toBe(f.operation.cookieSlot);

    expect(JSON.stringify(operation.body)).not.toContain(
      f.operation.credential,
    );

    expect(f.operations.prepare).toHaveBeenCalledExactlyOnceWith(
      {
        cookieSlot: f.context.cookieSlot,
        credential: f.context.credential,
        expectedRevision: 1n,
      },
      'EMAIL_LOGIN',
    );

    const completed = await agent
      .post(prefix + 'operation/confirm')
      .send({
        ...body,
        operationSlot: f.operation.cookieSlot,
      })
      .expect(200);

    expect(completed.body).toEqual({
      operationId: f.operationId,
      confirmed: true,
    });

    expect(f.operations.confirmCredential).toHaveBeenCalledExactlyOnceWith(
      {
        cookieSlot: f.context.cookieSlot,
        credential: f.context.credential,
        expectedRevision: 1n,
      },
      f.operation.cookieSlot,
      f.operation.credential,
      'EMAIL_LOGIN',
    );
  });

  it('rejects missing browser credentials', async () => {
    const f = await createApplication();

    await request(f.server)
      .post(prefix + 'context/confirm')
      .send({
        contextSlot: f.context.cookieSlot,
      })
      .expect(401);

    expect(f.contexts.confirm).not.toHaveBeenCalled();
  });

  it('rejects credentials supplied through JSON', async () => {
    const f = await createApplication();

    await request(f.server)
      .post(prefix + 'context/confirm')
      .send({
        contextSlot: f.context.cookieSlot,
        credential: f.context.credential,
      })
      .expect(400);

    expect(f.contexts.confirm).not.toHaveBeenCalled();
  });

  it('rejects duplicate credential cookies', async () => {
    const f = await createApplication();

    const name = 'cricket_auction_context_' + f.context.cookieSlot;

    const cookie = name + '=' + f.context.credential;

    await request(f.server)
      .post(prefix + 'context/confirm')
      .set('Cookie', cookie + '; ' + cookie)
      .send({
        contextSlot: f.context.cookieSlot,
      })
      .expect(401);

    expect(f.contexts.confirm).not.toHaveBeenCalled();
  });

  it('rejects duplicate JSON fields', async () => {
    const f = await createApplication();

    await request(f.server)
      .post(prefix + 'context/prepare')
      .set('Content-Type', 'application/json')
      .send('{"x":1,"x":2}')
      .expect(400);

    expect(f.contexts.prepare).not.toHaveBeenCalled();
  });

  it('enforces the context preparation limit at runtime', async () => {
    const f = await createApplication();

    for (let index = 0; index < 30; index++) {
      await request(f.server)
        .post(prefix + 'context/prepare')
        .send({})
        .expect(200);
    }

    const blocked = await request(f.server)
      .post(prefix + 'context/prepare')
      .send({})
      .expect(429);

    expect(blocked.headers['cache-control']).toBe('no-store');

    expect(f.contexts.prepare).toHaveBeenCalledTimes(30);

    // Other endpoint counters remain independent.
    await request(f.server)
      .post(prefix + 'context/confirm')
      .send({
        contextSlot: f.context.cookieSlot,
      })
      .expect(401);
  });

  it.each(['context/confirm', 'operation/prepare', 'operation/confirm'])(
    'enforces the approved runtime limit on %s',
    async (route) => {
      const f = await createApplication();

      const contextCookie =
        'cricket_auction_context_' +
        f.context.cookieSlot +
        '=' +
        f.context.credential;

      const operationCookie =
        'cricket_auction_operation_' +
        f.operation.cookieSlot +
        '=' +
        f.operation.credential;

      const body: Record<string, string> = {
        contextSlot: f.context.cookieSlot,
      };

      if (route !== 'context/confirm') {
        body.contextRevision = '1';
        body.kind = 'EMAIL_LOGIN';
      }

      if (route === 'operation/confirm') {
        body.operationSlot = f.operation.cookieSlot;
      }

      for (let index = 0; index < 120; index++) {
        await request(f.server)
          .post(prefix + route)
          .set('Cookie', contextCookie + '; ' + operationCookie)
          .send(body)
          .expect(200);
      }

      await request(f.server)
        .post(prefix + route)
        .set('Cookie', contextCookie + '; ' + operationCookie)
        .send(body)
        .expect(429);

      const handler =
        route === 'context/confirm'
          ? f.contexts.confirm
          : route === 'operation/prepare'
            ? f.operations.prepare
            : f.operations.confirmCredential;

      expect(handler).toHaveBeenCalledTimes(120);
    },
  );

  async function loginFixture() {
    const f = await createApplication(true);

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '1',
      operationSlot: f.operation.cookieSlot,
      identifier: 'synthetic-user',
      password: 'synthetic-password',
    };

    const contextCookie =
      'cricket_auction_context_' +
      f.context.cookieSlot +
      '=' +
      f.context.credential;

    const operationCookie =
      'cricket_auction_operation_' +
      f.operation.cookieSlot +
      '=' +
      f.operation.credential;

    const cookie = contextCookie + '; ' + operationCookie;

    const origin = 'http://localhost:4200';

    const execute = (
      input: Record<string, unknown> = body,
      suppliedCookie = cookie,
      suppliedOrigin = origin,
    ) =>
      request(f.server)
        .post(prefix + 'login')
        .set('Origin', suppliedOrigin)
        .set('Cookie', suppliedCookie)
        .send(input);

    return {
      ...f,
      body,
      cookie,
      contextCookie,
      operationCookie,
      origin,
      execute,
    };
  }

  it('issues and verifies a real signed access token', async () => {
    const f = await loginFixture();

    const identity = {
      userId: f.loginResult.userId,
      sessionId: f.loginResult.sessionId,
    };

    const issued = await f.accessTokens.issue(identity);

    expect(issued.tokenType).toBe('Bearer');
    expect(issued.expiresIn).toBe(900);

    expect(await f.accessTokens.verify(issued.accessToken)).toMatchObject(
      identity,
    );
  });

  it('delivers coordinated login credentials over HTTP', async () => {
    const f = await loginFixture();

    const issued = await f.accessTokens.issue({
      userId: f.loginResult.userId,
      sessionId: f.loginResult.sessionId,
    });

    f.loginWorkflow.login.mockResolvedValueOnce({
      ...f.loginResult,
      ...issued,
    });

    const result = await f.execute().expect(200);

    expect(result.headers['cache-control']).toBe('no-store');

    expect(result.body).toEqual({
      userId: f.loginResult.userId,
      sessionId: f.loginResult.sessionId,
      accessToken: issued.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
      sessionCreatedAt: f.loginResult.sessionCreatedAt,
      sessionExpiresAt: f.loginResult.sessionExpiresAt,
      refreshCookieSlot: f.refresh.cookieSlot,
      refreshGeneration: '0',
      contextRevision: '2',
    });

    const cookies = result.headers['set-cookie'];

    expect(Array.isArray(cookies)).toBe(true);
    expect(cookies).toHaveLength(2);

    expect(String(cookies)).toContain(
      'cricket_auction_refresh_' +
        f.refresh.cookieSlot +
        '=' +
        f.refresh.credential,
    );

    expect(String(cookies)).toContain(f.context.credential);
    expect(String(cookies)).toContain('HttpOnly');
    expect(String(cookies)).toContain('SameSite=Lax');
    expect(String(cookies)).toContain('Path=/api/v1/auth');

    expect(String(cookies)).not.toContain(f.operation.credential);

    for (const secret of [
      f.refresh.credential,
      f.context.credential,
      f.operation.credential,
      f.body.password,
    ]) {
      expect(JSON.stringify(result.body)).not.toContain(secret);
    }

    expect(f.loginWorkflow.login).toHaveBeenCalledExactlyOnceWith(
      {
        identifier: f.body.identifier,
        password: f.body.password,
      },
      {
        context: {
          cookieSlot: f.context.cookieSlot,
          credential: f.context.credential,
          expectedRevision: 1n,
        },
        recoveryCookieSlot: f.operation.cookieSlot,
        recoveryCredential: f.operation.credential,
        expectedKind: 'EMAIL_LOGIN',
      },
    );
  });

  it('rejects an untrusted origin before authentication', async () => {
    const f = await loginFixture();

    const result = await f
      .execute(f.body, f.cookie, 'https://untrusted.example')
      .expect(403);

    expect(result.headers['set-cookie']).toBeUndefined();
    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('rejects missing origin before authentication', async () => {
    const f = await loginFixture();

    await request(f.server)
      .post(prefix + 'login')
      .set('Cookie', f.cookie)
      .send(f.body)
      .expect(403);

    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it.each(['context', 'operation'])(
    'rejects missing %s cookie',
    async (missing) => {
      const f = await loginFixture();

      await f
        .execute(
          f.body,
          missing === 'context' ? f.operationCookie : f.contextCookie,
        )
        .expect(401);

      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    },
  );

  it.each(['context', 'operation'])(
    'rejects duplicate %s cookie',
    async (duplicate) => {
      const f = await loginFixture();

      const repeated =
        duplicate === 'context' ? f.contextCookie : f.operationCookie;

      await f.execute(f.body, f.cookie + '; ' + repeated).expect(401);

      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    },
  );

  it.each(['contextCredential', 'recoveryCredential', 'refreshToken'])(
    'rejects JSON credential %s',
    async (field) => {
      const f = await loginFixture();

      await f
        .execute({
          ...f.body,
          [field]: 'unexpected-secret',
        })
        .expect(400);

      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    },
  );

  it('rejects duplicate password fields in raw JSON', async () => {
    const f = await loginFixture();

    const raw =
      JSON.stringify(f.body).slice(0, -1) + ',"password":"duplicate"}';

    await request(f.server)
      .post(prefix + 'login')
      .set('Origin', f.origin)
      .set('Cookie', f.cookie)
      .set('Content-Type', 'application/json')
      .send(raw)
      .expect(400);

    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('rejects non-JSON login requests', async () => {
    const f = await loginFixture();

    await request(f.server)
      .post(prefix + 'login')
      .set('Origin', f.origin)
      .set('Cookie', f.cookie)
      .type('form')
      .send(f.body)
      .expect(415);

    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('rejects authorization headers on email login', async () => {
    const f = await loginFixture();

    await f.execute().set('Authorization', 'Bearer unexpected').expect(400);

    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it('rejects query parameters on email login', async () => {
    const f = await loginFixture();

    await f.execute().query({ credential: 'unexpected' }).expect(400);

    expect(f.loginWorkflow.login).not.toHaveBeenCalled();
  });

  it.each(['', '-1', '01', '1.5', '9223372036854775808'])(
    'rejects invalid context revision %s',
    async (revision) => {
      const f = await loginFixture();

      const result = await f.execute({
        ...f.body,
        contextRevision: revision,
      });

      expect([400, 401]).toContain(result.status);
      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    },
  );

  async function challengeFixture() {
    const f = await createApplication(true);

    f.challengeResult.timing.observedAtMs = performance.now();

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '1',
      operationSlot: f.operation.cookieSlot,
    };

    const ackBody = {
      ...body,
      challengeSlot: f.challenge.cookieSlot,
    };

    const contextCookie =
      'cricket_auction_context_' +
      f.context.cookieSlot +
      '=' +
      f.context.credential;

    const operationCookie =
      'cricket_auction_operation_' +
      f.operation.cookieSlot +
      '=' +
      f.operation.credential;

    const challengeCookie =
      'cricket_auction_challenge_' +
      f.challenge.cookieSlot +
      '=' +
      f.challenge.credential;

    const cookie = contextCookie + '; ' + operationCookie;
    const ackCookie = cookie + '; ' + challengeCookie;
    const origin = 'http://localhost:4200';

    const proof = {
      context: {
        cookieSlot: f.context.cookieSlot,
        credential: f.context.credential,
        expectedRevision: 1n,
      },
      recoveryCookieSlot: f.operation.cookieSlot,
      recoveryCredential: f.operation.credential,
      expectedKind: 'GOOGLE_CHALLENGE',
    };

    const execute = (
      action: 'issue' | 'acknowledge',
      input: Record<string, unknown> = action === 'issue' ? body : ackBody,
      suppliedCookie = action === 'issue' ? cookie : ackCookie,
      suppliedOrigin = origin,
    ) =>
      request(f.server)
        .post(prefix + 'google/challenge/' + action)
        .set('Origin', suppliedOrigin)
        .set('Cookie', suppliedCookie)
        .send(input);

    return {
      ...f,
      body,
      ackBody,
      cookie,
      ackCookie,
      contextCookie,
      operationCookie,
      challengeCookie,
      origin,
      proof,
      execute,
    };
  }

  it('delivers a coordinated Google challenge over HTTP', async () => {
    const f = await challengeFixture();

    const result = await f.execute('issue').expect(200);

    expect(result.body).toEqual({
      operationId: f.operationId,
      challengeSlot: f.challenge.cookieSlot,
      nonce: f.challengeResult.nonce,
      expiresAt: f.challengeResult.expiresAt,
    });

    expect(result.headers['cache-control']).toBe('no-store');

    const cookies = result.headers['set-cookie'];

    expect(Array.isArray(cookies)).toBe(true);
    expect(cookies).toHaveLength(1);
    expect(String(cookies)).toContain(f.challengeCookie);
    expect(String(cookies)).toContain('HttpOnly');
    expect(String(cookies)).toContain('SameSite=Lax');
    expect(String(cookies)).toContain('Path=/api/v1/auth');

    const maxAge = /Max-Age=(\d+)/.exec(String(cookies));

    expect(maxAge).not.toBeNull();
    expect(Number(maxAge?.[1])).toBeGreaterThan(0);
    expect(Number(maxAge?.[1])).toBeLessThanOrEqual(300);

    for (const secret of [
      f.context.credential,
      f.operation.credential,
      f.challenge.credential,
    ]) {
      expect(JSON.stringify(result.body)).not.toContain(secret);
    }

    expect(
      f.challengeIssuance.issueCoordinated,
    ).toHaveBeenCalledExactlyOnceWith(f.proof);

    expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
  });

  it('acknowledges the exact coordinated challenge', async () => {
    const f = await challengeFixture();

    const result = await f.execute('acknowledge').expect(200);

    expect(result.body).toEqual({ acknowledged: true });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.headers['set-cookie']).toBeUndefined();

    expect(
      f.challengeAcknowledgement.acknowledge,
    ).toHaveBeenCalledExactlyOnceWith(
      f.proof,
      f.challenge.cookieSlot,
      f.challenge.credential,
    );

    expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
  });

  it.each(['issue', 'acknowledge'] as const)(
    'rejects untrusted origin on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      await f
        .execute(action, undefined, undefined, 'https://untrusted.example')
        .expect(403);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects missing origin on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      await request(f.server)
        .post(prefix + 'google/challenge/' + action)
        .set('Cookie', f.ackCookie)
        .send(action === 'issue' ? f.body : f.ackBody)
        .expect(403);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['context', 'operation'] as const)(
    'rejects missing %s cookie during issuance',
    async (missing) => {
      const f = await challengeFixture();

      await f
        .execute(
          'issue',
          f.body,
          missing === 'context' ? f.operationCookie : f.contextCookie,
        )
        .expect(401);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
    },
  );

  it('rejects acknowledgement without the challenge cookie', async () => {
    const f = await challengeFixture();

    await f.execute('acknowledge', f.ackBody, f.cookie).expect(401);

    expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
  });

  it.each(['context', 'operation', 'challenge'] as const)(
    'rejects duplicate %s cookie during acknowledgement',
    async (duplicate) => {
      const f = await challengeFixture();

      const repeated =
        duplicate === 'context'
          ? f.contextCookie
          : duplicate === 'operation'
            ? f.operationCookie
            : f.challengeCookie;

      await f
        .execute('acknowledge', f.ackBody, f.ackCookie + '; ' + repeated)
        .expect(401);

      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects JSON credentials on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      await f
        .execute(action, {
          ...(action === 'issue' ? f.body : f.ackBody),
          browserBinding: f.challenge.credential,
        })
        .expect(400);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects duplicate JSON keys on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      const body = action === 'issue' ? f.body : f.ackBody;
      const raw = JSON.stringify(body).slice(0, -1) + ',"contextRevision":"2"}';

      await request(f.server)
        .post(prefix + 'google/challenge/' + action)
        .set('Origin', f.origin)
        .set('Cookie', f.ackCookie)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(400);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects non-JSON challenge %s requests',
    async (action) => {
      const f = await challengeFixture();

      await request(f.server)
        .post(prefix + 'google/challenge/' + action)
        .set('Origin', f.origin)
        .set('Cookie', f.ackCookie)
        .type('form')
        .send(action === 'issue' ? f.body : f.ackBody)
        .expect(415);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects authorization headers on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      await f
        .execute(action)
        .set('Authorization', 'Bearer unexpected')
        .expect(400);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'acknowledge'] as const)(
    'rejects query parameters on challenge %s',
    async (action) => {
      const f = await challengeFixture();

      await f.execute(action).query({ unexpected: 'value' }).expect(400);

      expect(f.challengeIssuance.issueCoordinated).not.toHaveBeenCalled();
      expect(f.challengeAcknowledgement.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('shares the Google authentication runtime budget', async () => {
    const f = await challengeFixture();

    for (let index = 0; index < 50; index++) {
      await f.execute(index % 2 === 0 ? 'issue' : 'acknowledge').expect(200);
    }

    await f.execute('issue').expect(429);
    await f.execute('acknowledge').expect(429);

    expect(f.challengeIssuance.issueCoordinated).toHaveBeenCalledTimes(25);

    expect(f.challengeAcknowledgement.acknowledge).toHaveBeenCalledTimes(25);

    // Password authentication must retain its independent budget.
    await request(f.server)
      .post(prefix + 'login')
      .set('Origin', f.origin)
      .set('Cookie', f.cookie)
      .send({
        ...f.body,
        identifier: 'synthetic-user',
        password: 'synthetic-password',
      })
      .expect(200);

    expect(f.loginWorkflow.login).toHaveBeenCalledTimes(1);
  });

  it('rejects expired challenge delivery without issuing a cookie', async () => {
    const f = await challengeFixture();

    f.challengeResult.timing.remainingMs = 1;

    const result = await f.execute('issue').expect(503);

    expect(result.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(result.body)).not.toContain(f.challenge.credential);
  });

  async function refreshFixture() {
    const f = await createApplication(true);

    const issued = await f.accessTokens.issue({
      userId: f.loginResult.userId,
      sessionId: f.loginResult.sessionId,
    });

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '1',
      operationSlot: f.operation.cookieSlot,
      refreshSlot: f.refresh.cookieSlot,
    };

    const cookieParts = {
      context:
        'cricket_auction_context_' +
        f.context.cookieSlot +
        '=' +
        f.context.credential,
      operation:
        'cricket_auction_operation_' +
        f.operation.cookieSlot +
        '=' +
        f.operation.credential,
      refresh:
        'cricket_auction_refresh_' +
        f.refresh.cookieSlot +
        '=' +
        f.refresh.credential,
    };

    const cookie = Object.values(cookieParts).join('; ');
    const origin = 'http://localhost:4200';

    function input(mode: 'refresh' | 'restore') {
      return mode === 'refresh'
        ? { ...body, signedEvidence: issued.accessToken }
        : { ...body };
    }

    function execute(
      mode: 'refresh' | 'restore',
      suppliedBody: Record<string, unknown> = input(mode),
      suppliedCookie = cookie,
      suppliedOrigin = origin,
    ) {
      return request(f.server)
        .post(prefix + 'session/' + mode)
        .set('Origin', suppliedOrigin)
        .set('Cookie', suppliedCookie)
        .send(suppliedBody);
    }

    return {
      ...f,
      body,
      cookieParts,
      cookie,
      origin,
      issued,
      input,
      execute,
    };
  }

  describe.each(['refresh', 'restore'] as const)(
    'Coordinated session %s runtime',
    (mode) => {
      it('delivers the rotated session without exposing secrets', async () => {
        const f = await refreshFixture();

        const result = await f.execute(mode).expect(200);

        expect(result.headers['cache-control']).toBe('no-store');

        expect(result.body).toEqual({
          userId: f.rotationResult.userId,
          sessionId: f.rotationResult.sessionId,
          accessToken: f.rotationResult.accessToken,
          tokenType: 'Bearer',
          expiresIn: 900,
          sessionCreatedAt: f.rotationResult.sessionCreatedAt,
          sessionExpiresAt: f.rotationResult.sessionExpiresAt,
          refreshCookieSlot: f.rotatedRefresh.cookieSlot,
          refreshGeneration: '1',
          contextRevision: '2',
        });

        const cookies = result.headers['set-cookie'];

        expect(Array.isArray(cookies)).toBe(true);
        expect(cookies).toHaveLength(2);

        expect(String(cookies)).toContain(
          'cricket_auction_refresh_' +
            f.rotatedRefresh.cookieSlot +
            '=' +
            f.rotatedRefresh.credential,
        );

        expect(String(cookies)).toContain('HttpOnly');
        expect(String(cookies)).toContain('SameSite=Lax');
        expect(String(cookies)).toContain('Path=/api/v1/auth');

        for (const secret of [
          f.context.credential,
          f.operation.credential,
          f.refresh.credential,
          f.rotatedRefresh.credential,
        ]) {
          expect(JSON.stringify(result.body)).not.toContain(secret);
        }

        const proof = {
          context: {
            cookieSlot: f.context.cookieSlot,
            credential: f.context.credential,
            expectedRevision: 1n,
          },
          recoveryCookieSlot: f.operation.cookieSlot,
          recoveryCredential: f.operation.credential,
          expectedKind:
            mode === 'refresh' ? 'SESSION_REFRESH' : 'SESSION_RESTORE',
        };

        const args = [f.refresh.credential, f.refresh.cookieSlot, proof];

        expect(f.refreshWorkflow[mode]).toHaveBeenCalledExactlyOnceWith(
          ...args,
          ...(mode === 'refresh' ? [f.issued.accessToken] : []),
        );

        expect(
          f.refreshWorkflow[mode === 'refresh' ? 'restore' : 'refresh'],
        ).not.toHaveBeenCalled();
      });

      it('rejects an untrusted origin', async () => {
        const f = await refreshFixture();

        await f
          .execute(mode, undefined, undefined, 'https://untrusted.example')
          .expect(403);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });

      it('rejects missing origin', async () => {
        const f = await refreshFixture();

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Cookie', f.cookie)
          .send(f.input(mode))
          .expect(403);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });

      it.each(['context', 'operation', 'refresh'] as const)(
        'rejects missing %s cookie',
        async (missing) => {
          const f = await refreshFixture();

          const cookie = Object.entries(f.cookieParts)
            .filter(([kind]) => kind !== missing)
            .map(([, value]) => value)
            .join('; ');

          await f.execute(mode, undefined, cookie).expect(401);

          expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
        },
      );

      it.each(['context', 'operation', 'refresh'] as const)(
        'rejects duplicate %s cookie',
        async (duplicate) => {
          const f = await refreshFixture();

          await f
            .execute(
              mode,
              undefined,
              f.cookie + '; ' + f.cookieParts[duplicate],
            )
            .expect(401);

          expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
        },
      );

      it.each(['refreshToken', 'contextCredential', 'recoveryCredential'])(
        'rejects unexpected JSON credential %s',
        async (field) => {
          const f = await refreshFixture();

          await f
            .execute(mode, {
              ...f.input(mode),
              [field]: 'unexpected-secret',
            })
            .expect(400);

          expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
        },
      );

      it('rejects duplicate JSON fields', async () => {
        const f = await refreshFixture();

        const raw =
          JSON.stringify(f.input(mode)).slice(0, -1) +
          ',"contextRevision":"2"}';

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Origin', f.origin)
          .set('Cookie', f.cookie)
          .set('Content-Type', 'application/json')
          .send(raw)
          .expect(400);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });

      it('rejects non-JSON requests', async () => {
        const f = await refreshFixture();

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Origin', f.origin)
          .set('Cookie', f.cookie)
          .type('form')
          .send(f.input(mode))
          .expect(415);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });

      it('rejects Authorization headers', async () => {
        const f = await refreshFixture();

        await f
          .execute(mode)
          .set('Authorization', 'Bearer unexpected')
          .expect(400);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });

      it('rejects query parameters', async () => {
        const f = await refreshFixture();

        await f.execute(mode).query({ unexpected: 'value' }).expect(400);

        expect(f.refreshWorkflow[mode]).not.toHaveBeenCalled();
      });
    },
  );

  it('rejects signed evidence on the restoration endpoint', async () => {
    const f = await refreshFixture();

    await f
      .execute('restore', {
        ...f.body,
        signedEvidence: f.issued.accessToken,
      })
      .expect(400);

    expect(f.refreshWorkflow.restore).not.toHaveBeenCalled();
  });

  it('requires signed evidence for established-session refresh', async () => {
    const f = await refreshFixture();

    await f.execute('refresh', f.body).expect(400);

    await f
      .execute('refresh', {
        ...f.body,
        signedEvidence: '',
      })
      .expect(401);

    expect(f.refreshWorkflow.refresh).not.toHaveBeenCalled();
  });

  it('shares one refresh and restoration IP budget', async () => {
    const f = await refreshFixture();

    for (let index = 0; index < 120; index++) {
      await f.execute(index % 2 === 0 ? 'refresh' : 'restore').expect(200);
    }

    await f.execute('refresh').expect(429);
    await f.execute('restore').expect(429);

    expect(f.refreshWorkflow.refresh).toHaveBeenCalledTimes(60);
    expect(f.refreshWorkflow.restore).toHaveBeenCalledTimes(60);

    await request(f.server)
      .post(prefix + 'login')
      .set('Origin', f.origin)
      .set('Cookie', f.cookie)
      .send({
        contextSlot: f.context.cookieSlot,
        contextRevision: '1',
        operationSlot: f.operation.cookieSlot,
        identifier: 'synthetic-user',
        password: 'synthetic-password',
      })
      .expect(200);

    expect(f.loginWorkflow.login).toHaveBeenCalledTimes(1);
  });

  async function recoveryFixture() {
    const f = await createApplication(true);

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '2',
      operationSlot: f.operation.cookieSlot,
      kind: 'EMAIL_LOGIN',
    };

    const parts = {
      context:
        'cricket_auction_context_' +
        f.context.cookieSlot +
        '=' +
        f.context.credential,
      operation:
        'cricket_auction_operation_' +
        f.operation.cookieSlot +
        '=' +
        f.operation.credential,
      refresh:
        'cricket_auction_refresh_' +
        f.refresh.cookieSlot +
        '=' +
        f.refresh.credential,
    };

    const cookie = Object.values(parts).join('; ');
    const withoutRefresh = parts.context + '; ' + parts.operation;
    const origin = 'http://localhost:4200';

    const execute = (
      mode: 'recover' | 'acknowledge',
      input: Record<string, unknown> = body,
      suppliedCookie = cookie,
      suppliedOrigin = origin,
    ) =>
      request(f.server)
        .post(prefix + 'session/' + mode)
        .set('Origin', suppliedOrigin)
        .set('Cookie', suppliedCookie)
        .send(input);

    const handler = (mode: 'recover' | 'acknowledge') =>
      mode === 'recover'
        ? f.recovery.recoverWithAuthoritativeCookie
        : f.acknowledgement.acknowledgeWithAuthoritativeCookie;

    return {
      ...f,
      body,
      parts,
      cookie,
      withoutRefresh,
      origin,
      execute,
      handler,
    };
  }

  describe.each(['recover', 'acknowledge'] as const)(
    'Coordinated recovery HTTP %s',
    (mode) => {
      it.each([
        'EMAIL_LOGIN',
        'GOOGLE_LOGIN',
        'GOOGLE_ENROLLMENT',
        'SESSION_REFRESH',
        'SESSION_RESTORE',
      ])('binds supported operation %s', async (kind) => {
        const f = await recoveryFixture();

        const result = await f
          .execute(mode, {
            ...f.body,
            kind,
          })
          .expect(200);

        expect(f.handler(mode)).toHaveBeenCalledExactlyOnceWith(
          {
            context: {
              cookieSlot: f.context.cookieSlot,
              credential: f.context.credential,
              expectedRevision: 2n,
            },
            recoveryCookieSlot: f.operation.cookieSlot,
            recoveryCredential: f.operation.credential,
            expectedKind: kind,
          },
          expect.any(Function),
        );

        expect(result.body).toEqual(
          mode === 'recover'
            ? {
                outcome: 'ACKNOWLEDGEMENT_REQUIRED',
                contextRevision: '3',
              }
            : {
                acknowledged: true,
                outcome: 'SESSION',
              },
        );

        expect(result.headers['cache-control']).toBe('no-store');
        expect(result.headers['set-cookie']).toBeUndefined();

        for (const secret of [
          f.context.credential,
          f.operation.credential,
          f.refresh.credential,
          'hidden-recovery-secret',
          'hidden-ack-secret',
        ]) {
          expect(JSON.stringify(result.body)).not.toContain(secret);
        }
      });

      it('passes authoritative cookie absence to the core', async () => {
        const f = await recoveryFixture();

        const result = await f
          .execute(mode, f.body, f.withoutRefresh)
          .expect(200);

        expect(result.body).toEqual(
          mode === 'recover'
            ? { outcome: 'RECOVERED', contextRevision: '3' }
            : { acknowledged: true, outcome: 'REVOKED' },
        );

        expect(result.headers['set-cookie']).toBeUndefined();
      });

      it('does not substitute an unrelated refresh cookie', async () => {
        const f = await recoveryFixture();
        const unrelated = generator.generate();

        const cookie =
          f.withoutRefresh +
          '; cricket_auction_refresh_' +
          unrelated.cookieSlot +
          '=' +
          unrelated.credential;

        const result = await f.execute(mode, f.body, cookie).expect(200);

        expect(result.body.outcome).toBe(
          mode === 'recover' ? 'RECOVERED' : 'REVOKED',
        );
      });

      it.each(['context', 'operation'] as const)(
        'rejects missing %s credentials',
        async (missing) => {
          const f = await recoveryFixture();

          const cookie = Object.entries(f.parts)
            .filter(([kind]) => kind !== missing)
            .map(([, value]) => value)
            .join('; ');

          await f.execute(mode, f.body, cookie).expect(401);

          expect(f.handler(mode)).not.toHaveBeenCalled();
        },
      );

      it.each(['context', 'operation', 'refresh'] as const)(
        'rejects duplicate %s cookies',
        async (duplicate) => {
          const f = await recoveryFixture();

          const result = await f
            .execute(mode, f.body, f.cookie + '; ' + f.parts[duplicate])
            .expect(401);

          expect(result.headers['set-cookie']).toBeUndefined();

          if (duplicate !== 'refresh') {
            expect(f.handler(mode)).not.toHaveBeenCalled();
          }
        },
      );

      it('rejects malformed authoritative refresh cookies', async () => {
        const f = await recoveryFixture();

        await f
          .execute(
            mode,
            f.body,
            f.withoutRefresh +
              '; cricket_auction_refresh_' +
              f.refresh.cookieSlot +
              '=invalid',
          )
          .expect(401);
      });

      it.each([
        'refreshSlot',
        'refreshCookieSlot',
        'refreshToken',
        'contextCredential',
        'recoveryCredential',
      ])('rejects client-supplied field %s', async (field) => {
        const f = await recoveryFixture();

        await f
          .execute(mode, {
            ...f.body,
            [field]: 'unexpected',
          })
          .expect(400);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects unsupported operation kinds', async () => {
        const f = await recoveryFixture();

        await f
          .execute(mode, {
            ...f.body,
            kind: 'PASSWORD_RESET',
          })
          .expect(400);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects untrusted origins', async () => {
        const f = await recoveryFixture();

        await f
          .execute(mode, f.body, f.cookie, 'https://untrusted.example')
          .expect(403);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects missing origins', async () => {
        const f = await recoveryFixture();

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Cookie', f.cookie)
          .send(f.body)
          .expect(403);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects duplicate JSON fields', async () => {
        const f = await recoveryFixture();

        const raw =
          JSON.stringify(f.body).slice(0, -1) + ',"contextRevision":"3"}';

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Origin', f.origin)
          .set('Cookie', f.cookie)
          .set('Content-Type', 'application/json')
          .send(raw)
          .expect(400);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects non-JSON requests', async () => {
        const f = await recoveryFixture();

        await request(f.server)
          .post(prefix + 'session/' + mode)
          .set('Origin', f.origin)
          .set('Cookie', f.cookie)
          .type('form')
          .send(f.body)
          .expect(415);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects authorization headers', async () => {
        const f = await recoveryFixture();

        await f
          .execute(mode)
          .set('Authorization', 'Bearer unexpected')
          .expect(400);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('rejects query parameters', async () => {
        const f = await recoveryFixture();

        await f.execute(mode).query({ unexpected: 'value' }).expect(400);

        expect(f.handler(mode)).not.toHaveBeenCalled();
      });

      it('enforces its existing IP rate limit', async () => {
        const f = await recoveryFixture();

        for (let index = 0; index < 120; index++) {
          await f.execute(mode).expect(200);
        }

        await f.execute(mode).expect(429);

        expect(f.handler(mode)).toHaveBeenCalledTimes(120);

        await f
          .execute(mode === 'recover' ? 'acknowledge' : 'recover')
          .expect(200);
      });
    },
  );

  async function statusFixture() {
    const f = await createApplication(true);

    const body = {
      contextSlot: f.context.cookieSlot,
      contextRevision: '1',
      operationSlot: f.operation.cookieSlot,
      kind: 'EMAIL_LOGIN',
    };

    const contextCookie =
      'cricket_auction_context_' +
      f.context.cookieSlot +
      '=' +
      f.context.credential;

    const operationCookie =
      'cricket_auction_operation_' +
      f.operation.cookieSlot +
      '=' +
      f.operation.credential;

    const cookie = contextCookie + '; ' + operationCookie;
    const origin = 'http://localhost:4200';

    const execute = (
      input: Record<string, unknown> = body,
      suppliedCookie = cookie,
      suppliedOrigin = origin,
    ) =>
      request(f.server)
        .post(prefix + 'operation/status')
        .set('Origin', suppliedOrigin)
        .set('Cookie', suppliedCookie)
        .send(input);

    return {
      ...f,
      body,
      cookie,
      origin,
      contextCookie,
      operationCookie,
      execute,
    };
  }

  describe('Email login failure HTTP runtime', () => {
    async function failureFixture() {
      const f = await statusFixture();

      const execute = (
        input: Record<string, unknown> = f.body,
        cookie = f.cookie,
        origin = f.origin,
      ) =>
        request(f.server)
          .post(prefix + 'operation/finalize-failure')
          .set('Origin', origin)
          .set('Cookie', cookie)
          .send(input);

      return { ...f, finalize: execute };
    }

    it('binds exact credentials and returns only confirmed failure', async () => {
      const f = await failureFixture();
      const result = await f.finalize().expect(200);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).toHaveBeenCalledExactlyOnceWith({
        context: {
          cookieSlot: f.context.cookieSlot,
          credential: f.context.credential,
          expectedRevision: 1n,
        },
        recoveryCookieSlot: f.operation.cookieSlot,
        recoveryCredential: f.operation.credential,
        expectedKind: 'EMAIL_LOGIN',
      });

      expect(result.body).toEqual({
        outcome: 'FAILED',
        contextRevision: '1',
      });

      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['set-cookie']).toBeUndefined();

      expect(f.operationStatus.status).not.toHaveBeenCalled();
      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    });

    it('supports repeated confirmation without issuing credentials', async () => {
      const f = await failureFixture();

      const first = await f.finalize().expect(200);
      const second = await f.finalize().expect(200);

      expect(second.body).toEqual(first.body);
      expect(first.headers['set-cookie']).toBeUndefined();
      expect(second.headers['set-cookie']).toBeUndefined();

      expect(f.operationStatus.finalizeEmailLoginFailure).toHaveBeenCalledTimes(
        2,
      );
      expect(f.loginWorkflow.login).not.toHaveBeenCalled();
    });

    it.each(['context', 'operation'] as const)(
      'rejects missing %s credentials',
      async (missing) => {
        const f = await failureFixture();

        await f
          .finalize(
            f.body,
            missing === 'context' ? f.operationCookie : f.contextCookie,
          )
          .expect(401);

        expect(
          f.operationStatus.finalizeEmailLoginFailure,
        ).not.toHaveBeenCalled();
      },
    );

    it.each(['context', 'operation'] as const)(
      'rejects duplicate %s cookies',
      async (duplicate) => {
        const f = await failureFixture();

        const repeated =
          duplicate === 'context' ? f.contextCookie : f.operationCookie;

        await f.finalize(f.body, f.cookie + '; ' + repeated).expect(401);

        expect(
          f.operationStatus.finalizeEmailLoginFailure,
        ).not.toHaveBeenCalled();
      },
    );

    it.each([
      'GOOGLE_CHALLENGE',
      'GOOGLE_LOGIN',
      'GOOGLE_ENROLLMENT',
      'SESSION_REFRESH',
      'SESSION_RESTORE',
      'PASSWORD_RESET',
    ])('rejects non-email operation %s', async (kind) => {
      const f = await failureFixture();

      await f
        .finalize({
          ...f.body,
          kind,
        })
        .expect(400);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it.each([
      'password',
      'identifier',
      'accessToken',
      'refreshToken',
      'contextCredential',
      'recoveryCredential',
      'operationId',
      'sessionId',
    ])('rejects unexpected field %s', async (field) => {
      const f = await failureFixture();

      await f
        .finalize({
          ...f.body,
          [field]: 'unexpected',
        })
        .expect(400);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects untrusted origins', async () => {
      const f = await failureFixture();

      await f
        .finalize(f.body, f.cookie, 'https://untrusted.example')
        .expect(403);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects missing origins', async () => {
      const f = await failureFixture();

      await request(f.server)
        .post(prefix + 'operation/finalize-failure')
        .set('Cookie', f.cookie)
        .send(f.body)
        .expect(403);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects duplicate JSON fields', async () => {
      const f = await failureFixture();

      const raw =
        JSON.stringify(f.body).slice(0, -1) + ',"contextRevision":"2"}';

      await request(f.server)
        .post(prefix + 'operation/finalize-failure')
        .set('Origin', f.origin)
        .set('Cookie', f.cookie)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(400);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects non-JSON requests', async () => {
      const f = await failureFixture();

      await request(f.server)
        .post(prefix + 'operation/finalize-failure')
        .set('Origin', f.origin)
        .set('Cookie', f.cookie)
        .type('form')
        .send(f.body)
        .expect(415);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects authorization headers', async () => {
      const f = await failureFixture();

      await f.finalize().set('Authorization', 'Bearer unexpected').expect(400);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      const f = await failureFixture();

      await f.finalize().query({ unexpected: 'value' }).expect(400);

      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it.each(['', '-1', '01', '1.5', '9223372036854775808'])(
      'rejects invalid revision %s',
      async (revision) => {
        const f = await failureFixture();

        const result = await f.finalize({
          ...f.body,
          contextRevision: revision,
        });

        expect([400, 401]).toContain(result.status);

        expect(
          f.operationStatus.finalizeEmailLoginFailure,
        ).not.toHaveBeenCalled();
      },
    );

    it.each([
      'PENDING',
      'SESSION_COMMITTED',
      'ACCOUNT_COMMITTED',
      'SUPERSEDED',
    ])('rejects unconfirmed outcome %s', async (outcome) => {
      const f = await failureFixture();

      f.operationStatus.finalizeEmailLoginFailure.mockResolvedValueOnce({
        outcome,
        contextRevision: 1n,
        internalSecret: 'hidden-failure-secret',
      });

      const result = await f.finalize().expect(409);

      expect(result.headers['set-cookie']).toBeUndefined();
      expect(JSON.stringify(result.body)).not.toContain(
        'hidden-failure-secret',
      );
    });

    it('rejects mismatched context revision', async () => {
      const f = await failureFixture();

      f.operationStatus.finalizeEmailLoginFailure.mockResolvedValueOnce({
        outcome: 'FAILED',
        contextRevision: 2n,
        internalSecret: 'hidden-failure-secret',
      });

      const result = await f.finalize().expect(409);
      expect(result.headers['set-cookie']).toBeUndefined();
    });

    it('preserves read-only FAILED status reconciliation', async () => {
      const f = await failureFixture();

      f.operationStatus.status.mockResolvedValueOnce({
        outcome: 'FAILED',
        contextRevision: 1n,
        originalRevision: 1n,
        internalSecret: 'hidden-status-secret',
      });

      const result = await f.execute().expect(200);

      expect(result.body).toEqual({
        outcome: 'FAILED',
        contextRevision: '1',
        originalRevision: '1',
      });

      expect(result.headers['set-cookie']).toBeUndefined();
      expect(
        f.operationStatus.finalizeEmailLoginFailure,
      ).not.toHaveBeenCalled();
    });

    it('shares the existing operation-confirm IP budget', async () => {
      const f = await failureFixture();

      for (let i = 0; i < 60; i++) {
        await f.execute().expect(200);
        await f.finalize().expect(200);
      }

      await f.finalize().expect(429);
      await f.execute().expect(429);

      expect(f.operationStatus.status).toHaveBeenCalledTimes(60);

      expect(f.operationStatus.finalizeEmailLoginFailure).toHaveBeenCalledTimes(
        60,
      );
    });
  });

  describe('Authoritative session inspection HTTP integration', () => {
    async function inspectionApplication() {
      const context = generator.generate();

      const identity = {
        userId: 'd542ad29-0f5d-4a23-9504-187e56dd1450',
        sessionId: 'e542ad29-0f5d-4a23-9504-187e56dd1450',
        expiresAt: Math.floor(Date.now() / 1000) + 600,
      };

      const authentication = {
        verifyAccessIdentity: vi.fn().mockResolvedValue(identity),
      };

      const inspections = {
        inspect: vi.fn().mockResolvedValue({
          status: 'ACTIVE',
          userId: identity.userId,
          sessionId: identity.sessionId,
          contextRevision: 7n,
          internalSecret: 'must-not-be-exposed',
        }),
      };

      const module = await builder()
        .overrideProvider(AuthenticatedSessionService)
        .useValue(authentication)
        .overrideProvider(CoordinatedSessionInspectionService)
        .useValue(inspections)
        .compile();

      app = module.createNestApplication({ logger: false });
      app.setGlobalPrefix('api/v1');
      app.use(authNoStoreMiddleware);
      app.use(cookieParser());
      app.use(createAuthJsonRoutesMiddleware());

      const cookieService = module.get(CoordinatedCredentialCookieService);
      const cookies: string[] = [];

      const capture = {
        cookie(name: string, value: string) {
          cookies.push(name + '=' + value);
          return capture;
        },
      };

      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'context',
        context.cookieSlot,
        context.credential,
        new Date(Date.now() + 600000),
      );

      await app.init();

      const server = app.getHttpServer();
      const path = '/api/v1/auth/coordinated/session/inspect';

      const body = {
        contextSlot: context.cookieSlot,
        contextRevision: '7',
      };

      const execute = () =>
        request(server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .set('Cookie', cookies.join('; '));

      return {
        context,
        identity,
        authentication,
        inspections,
        cookies,
        server,
        path,
        body,
        execute,
      };
    }

    it.each([
      'ACTIVE',
      'REVOKED',
      'REVOKED_RECONCILIATION_REQUIRED',
    ] as const)(
      'returns only the exact %s evidence without cookie mutation',
      async (status) => {
        const f = await inspectionApplication();

        f.inspections.inspect.mockResolvedValueOnce({
          status,
          userId: f.identity.userId,
          sessionId: f.identity.sessionId,
          contextRevision: 7n,
          internalSecret: 'must-not-be-exposed',
        });

        const result = await f.execute().send(f.body).expect(200);

        expect(result.body).toEqual({
          status,
          userId: f.identity.userId,
          sessionId: f.identity.sessionId,
          contextRevision: '7',
        });

        expect(result.headers['cache-control']).toBe('no-store');
        expect(result.headers['set-cookie']).toBeUndefined();

        expect(f.authentication.verifyAccessIdentity).toHaveBeenCalledTimes(1);

        expect(f.inspections.inspect).toHaveBeenCalledExactlyOnceWith(
          f.identity,
          {
            cookieSlot: f.context.cookieSlot,
            credential: f.context.credential,
            expectedRevision: 7n,
          },
        );
      },
    );

    it('rejects missing context credentials', async () => {
      const f = await inspectionApplication();

      await request(f.server)
        .post(f.path)
        .set('Origin', 'http://localhost:4200')
        .send(f.body)
        .expect(401);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('rejects an untrusted origin', async () => {
      const f = await inspectionApplication();

      await request(f.server)
        .post(f.path)
        .set('Origin', 'https://untrusted.example')
        .set('Cookie', f.cookies.join('; '))
        .send(f.body)
        .expect(403);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('rejects caller-supplied identity', async () => {
      const f = await inspectionApplication();

      await f
        .execute()
        .send({ ...f.body, sessionId: f.identity.sessionId })
        .expect(400);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('rejects unexpected query parameters', async () => {
      const f = await inspectionApplication();

      await f.execute().query({ unexpected: 'true' }).send(f.body).expect(400);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('rejects duplicate JSON keys', async () => {
      const f = await inspectionApplication();

      const duplicate =
        '{"contextSlot":"' +
        f.context.cookieSlot +
        '","contextRevision":"7","contextRevision":"8"}';

      await f
        .execute()
        .set('Content-Type', 'application/json')
        .send(duplicate)
        .expect(400);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('rejects form-encoded requests', async () => {
      const f = await inspectionApplication();

      await f.execute().type('form').send(f.body).expect(415);

      expect(f.inspections.inspect).not.toHaveBeenCalled();
    });

    it('preserves the existing 120-request inspection IP limit', async () => {
      const f = await inspectionApplication();

      for (let index = 0; index < 120; index++) {
        await f.execute().send(f.body).expect(200);
      }

      await f.execute().send(f.body).expect(429);

      expect(f.inspections.inspect).toHaveBeenCalledTimes(120);
    }, 20_000);
  });

  describe('Final revocation reconciliation HTTP integration', () => {
    async function reconciliationApplication() {
      const context = generator.generate();
      const unrelated = generator.generate();

      const identity = {
        userId: 'd542ad29-0f5d-4a23-9504-187e56dd1450',
        sessionId: 'e542ad29-0f5d-4a23-9504-187e56dd1450',
      };

      const authentication = {
        verifyAccessIdentity: vi.fn().mockResolvedValue(identity),
      };

      const revocations = {
        execute: vi.fn().mockResolvedValue({
          contextRevision: 2n,
          internalSecret: 'must-not-be-exposed',
        }),
      };

      const module = await builder()
        .overrideProvider(AuthenticatedSessionService)
        .useValue(authentication)
        .overrideProvider(CoordinatedRevocationService)
        .useValue(revocations)
        .compile();

      app = module.createNestApplication({ logger: false });
      app.setGlobalPrefix('api/v1');
      app.use(authNoStoreMiddleware);
      app.use(cookieParser());
      app.use(createAuthJsonRoutesMiddleware());

      const cookieService = module.get(CoordinatedCredentialCookieService);

      const cookies: string[] = [];

      const capture = {
        cookie(name: string, value: string) {
          cookies.push(name + '=' + value);
          return capture;
        },
      };

      const expiresAt = new Date(Date.now() + 600000);

      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'context',
        context.cookieSlot,
        context.credential,
        expiresAt,
      );

      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'refresh',
        unrelated.cookieSlot,
        unrelated.credential,
        expiresAt,
      );

      await app.init();

      const server = app.getHttpServer();

      const path = '/api/v1/auth/coordinated/revocation/reconcile';

      const body = {
        contextSlot: context.cookieSlot,
        contextRevision: '1',
      };

      const execute = () =>
        request(server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .set('Cookie', cookies.join('; '));

      return {
        server,
        path,
        body,
        context,
        identity,
        authentication,
        revocations,
        cookies,
        execute,
      };
    }

    it('forwards exact signed identity and context without cookie mutation', async () => {
      const f = await reconciliationApplication();

      const result = await f.execute().send(f.body).expect(200);

      expect(result.body).toEqual({
        contextRevision: '2',
      });

      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['set-cookie']).toBeUndefined();

      expect(f.authentication.verifyAccessIdentity).toHaveBeenCalledTimes(1);

      expect(f.revocations.execute).toHaveBeenCalledExactlyOnceWith(
        f.identity,
        {
          cookieSlot: f.context.cookieSlot,
          credential: f.context.credential,
          expectedRevision: 1n,
        },
        { kind: 'VERIFIED_RECONCILIATION' },
      );
    });

    it('rejects missing context credentials', async () => {
      const f = await reconciliationApplication();

      await request(f.server)
        .post(f.path)
        .set('Origin', 'http://localhost:4200')
        .send(f.body)
        .expect(401);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });

    it('rejects an untrusted origin', async () => {
      const f = await reconciliationApplication();

      await request(f.server)
        .post(f.path)
        .set('Origin', 'https://untrusted.example')
        .set('Cookie', f.cookies.join('; '))
        .send(f.body)
        .expect(403);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });

    it('rejects caller-supplied session identity', async () => {
      const f = await reconciliationApplication();

      await f
        .execute()
        .send({
          ...f.body,
          sessionId: f.identity.sessionId,
        })
        .expect(400);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });

    it('rejects unexpected query parameters', async () => {
      const f = await reconciliationApplication();

      await f.execute().query({ unexpected: 'true' }).send(f.body).expect(400);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });

    it('rejects duplicate JSON keys', async () => {
      const f = await reconciliationApplication();

      const duplicate =
        '{"contextSlot":"' +
        f.context.cookieSlot +
        '","contextRevision":"1","contextRevision":"2"}';

      await f
        .execute()
        .set('Content-Type', 'application/json')
        .send(duplicate)
        .expect(400);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });

    it('rejects form-encoded requests', async () => {
      const f = await reconciliationApplication();

      await f.execute().type('form').send(f.body).expect(415);

      expect(f.revocations.execute).not.toHaveBeenCalled();
    });
  });

  describe('Final logout HTTP integration', () => {
    async function logoutApplication() {
      const context = generator.generate();
      const operation = generator.generate();
      const refresh = generator.generate();
      const unrelated = generator.generate();

      const operationId = 'f542ad29-0f5d-4a23-9504-187e56dd1450';
      const identity = {
        userId: 'd542ad29-0f5d-4a23-9504-187e56dd1450',
        sessionId: 'e542ad29-0f5d-4a23-9504-187e56dd1450',
      };

      const revocations = {
        execute: vi.fn().mockResolvedValue({
          operationId,
          contextRevision: 2n,
          ownedRefreshCookieSlot: refresh.cookieSlot,
        }),
      };

      const outcomes = {
        status: vi.fn().mockResolvedValue({
          operationId,
          outcome: 'LOGOUT_COMMITTED',
          originalRevision: 1n,
          contextRevision: 2n,
        }),
        acknowledge: vi.fn().mockResolvedValue({
          operationId,
          outcome: 'LOGOUT_ACKNOWLEDGED',
          originalRevision: 1n,
          contextRevision: 2n,
          acknowledgedAt: new Date(),
        }),
      };

      const module = await builder()
        .overrideProvider(CoordinatedDurableLogoutService)
        .useValue(revocations)
        .overrideProvider(AuthLogoutStatusService)
        .useValue(outcomes)
        .overrideProvider(AuthenticatedSessionService)
        .useValue({
          verifyAccessIdentity: vi.fn().mockResolvedValue(identity),
        })
        .compile();

      app = module.createNestApplication({ logger: false });
      app.setGlobalPrefix('api/v1');
      app.use(authNoStoreMiddleware);
      app.use(cookieParser());
      app.use(createAuthJsonRoutesMiddleware());

      const cookieService = module.get(CoordinatedCredentialCookieService);
      const cookies: string[] = [];

      const capture = {
        cookie(name: string, value: string) {
          cookies.push(name + '=' + value);
          return capture;
        },
      };

      const expiresAt = new Date(Date.now() + 600000);

      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'context',
        context.cookieSlot,
        context.credential,
        expiresAt,
      );
      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'operation',
        operation.cookieSlot,
        operation.credential,
        expiresAt,
      );
      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'refresh',
        refresh.cookieSlot,
        refresh.credential,
        expiresAt,
      );
      cookieService.set(
        capture as unknown as Parameters<typeof cookieService.set>[0],
        'refresh',
        unrelated.cookieSlot,
        unrelated.credential,
        expiresAt,
      );

      await app.init();

      return {
        server: app.getHttpServer(),
        context,
        operation,
        refresh,
        unrelated,
        identity,
        operationId,
        revocations,
        outcomes,
        cookie: cookies.join('; '),
        body: {
          contextSlot: context.cookieSlot,
          contextRevision: '1',
          operationSlot: operation.cookieSlot,
        },
      };
    }

    it('executes exact-session logout and clears only the committed owned cookie', async () => {
      const f = await logoutApplication();

      const result = await request(f.server)
        .post(prefix + 'logout/execute')
        .set('Origin', 'http://localhost:4200')
        .set('Cookie', f.cookie)
        .send({
          ...f.body,
          refreshSlot: f.unrelated.cookieSlot,
        })
        .expect(200);

      expect(result.body).toEqual({
        operationId: f.operationId,
        contextRevision: '2',
      });

      expect(result.headers['cache-control']).toBe('no-store');

      expect(f.revocations.execute).toHaveBeenCalledExactlyOnceWith(
        f.identity,
        {
          context: {
            cookieSlot: f.context.cookieSlot,
            credential: f.context.credential,
            expectedRevision: 1n,
          },
          recoveryCookieSlot: f.operation.cookieSlot,
          recoveryCredential: f.operation.credential,
          expectedKind: 'SESSION_LOGOUT',
        },
        { kind: 'VERIFIED_ACCESS' },
        expect.any(Date),
      );

      const cleared = result.headers['set-cookie'];
      expect(cleared).toHaveLength(1);
      expect(String(cleared)).toContain(f.refresh.cookieSlot);
      expect(String(cleared)).not.toContain(f.unrelated.cookieSlot);
      expect(String(cleared)).not.toContain(f.operation.cookieSlot);
      expect(String(cleared)).not.toContain(f.context.cookieSlot);
    });

    it('recovers committed logout and acknowledges using original revision', async () => {
      const f = await logoutApplication();

      const status = await request(f.server)
        .post(prefix + 'logout/status')
        .set('Origin', 'http://localhost:4200')
        .set('Cookie', f.cookie)
        .send(f.body)
        .expect(200);

      expect(status.body).toEqual({
        operationId: f.operationId,
        outcome: 'LOGOUT_COMMITTED',
        originalRevision: '1',
        contextRevision: '2',
      });

      const ack = await request(f.server)
        .post(prefix + 'logout/acknowledge')
        .set('Origin', 'http://localhost:4200')
        .set('Cookie', f.cookie)
        .send(f.body)
        .expect(200);

      expect(ack.body).toMatchObject({
        operationId: f.operationId,
        outcome: 'LOGOUT_ACKNOWLEDGED',
        originalRevision: '1',
        contextRevision: '2',
      });

      expect(status.headers['set-cookie']).toBeUndefined();
      expect(ack.headers['set-cookie']).toBeUndefined();
      expect(f.revocations.execute).not.toHaveBeenCalled();
      expect(f.outcomes.status).toHaveBeenCalledTimes(1);
      expect(f.outcomes.acknowledge).toHaveBeenCalledTimes(1);
    });

    it('enforces one shared logout rate-limit budget across endpoints', async () => {
      const f = await logoutApplication();

      for (let i = 0; i < 120; i++) {
        const route = i % 2 === 0 ? 'status' : 'acknowledge';

        await request(f.server)
          .post(prefix + 'logout/' + route)
          .set('Origin', 'http://localhost:4200')
          .set('Cookie', f.cookie)
          .send(f.body)
          .expect(200);
      }

      await request(f.server)
        .post(prefix + 'logout/execute')
        .set('Origin', 'http://localhost:4200')
        .set('Cookie', f.cookie)
        .send({ ...f.body, refreshSlot: f.refresh.cookieSlot })
        .expect(429);

      expect(f.outcomes.status).toHaveBeenCalledTimes(60);
      expect(f.outcomes.acknowledge).toHaveBeenCalledTimes(60);
      expect(f.revocations.execute).not.toHaveBeenCalled();
    }, 30000);
  });

  describe('Dedicated logout HTTP runtime', () => {
    const routes = [
      'prepare',
      'confirm',
      'execute',
      'status',
      'acknowledge',
      'preparation-status',
      'cancel-preparation',
    ] as const;

    function bodyFor(route: (typeof routes)[number]) {
      const context = {
        contextSlot: 'a'.repeat(64),
        contextRevision: '1',
      };

      if (
        route === 'prepare' ||
        route === 'preparation-status' ||
        route === 'cancel-preparation'
      ) {
        return {
          ...context,
          requestId: '11111111-1111-4111-8111-111111111111',
        };
      }

      const operation = {
        ...context,
        operationSlot: 'b'.repeat(64),
      };

      return route === 'execute'
        ? { ...operation, refreshSlot: 'c'.repeat(64) }
        : operation;
    }

    for (const route of routes) {
      const path = prefix + 'logout/' + route;

      it(route + ': rejects missing credential proof', async () => {
        const f = await createApplication(true);

        const result = await request(f.server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .send(bodyFor(route))
          .expect(401);

        expect(result.headers['cache-control']).toBe('no-store');
        expect(result.headers['set-cookie']).toBeUndefined();
      });

      it(route + ': rejects untrusted origin', async () => {
        const f = await createApplication(true);

        await request(f.server)
          .post(path)
          .set('Origin', 'https://untrusted.example')
          .send(bodyFor(route))
          .expect(403);
      });

      it(route + ': rejects missing origin', async () => {
        const f = await createApplication(true);

        await request(f.server).post(path).send(bodyFor(route)).expect(403);
      });

      it(route + ': rejects unexpected identity fields', async () => {
        const f = await createApplication(true);

        await request(f.server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .send({
            ...bodyFor(route),
            sessionId: 'substituted-session',
          })
          .expect(400);
      });

      it(route + ': rejects query parameters', async () => {
        const f = await createApplication(true);

        await request(f.server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .query({ unexpected: 'value' })
          .send(bodyFor(route))
          .expect(400);
      });

      it(route + ': rejects duplicate JSON fields', async () => {
        const f = await createApplication(true);

        const raw =
          JSON.stringify(bodyFor(route)).slice(0, -1) +
          ',"contextRevision":"2"}';

        await request(f.server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .set('Content-Type', 'application/json')
          .send(raw)
          .expect(400);
      });

      it(route + ': rejects non-JSON content', async () => {
        const f = await createApplication(true);

        await request(f.server)
          .post(path)
          .set('Origin', 'http://localhost:4200')
          .type('form')
          .send(bodyFor(route))
          .expect(415);
      });
    }
  });

  describe('Operation status HTTP runtime', () => {
    it.each([
      'EMAIL_LOGIN',
      'GOOGLE_CHALLENGE',
      'GOOGLE_LOGIN',
      'GOOGLE_ENROLLMENT',
      'SESSION_REFRESH',
      'SESSION_RESTORE',
    ])('binds exact credentials for %s', async (kind) => {
      const f = await statusFixture();

      const expectedOutcome =
        kind === 'GOOGLE_CHALLENGE' ? 'PENDING' : 'SESSION_COMMITTED';
      const expectedRevision = kind === 'GOOGLE_CHALLENGE' ? '1' : '2';

      f.operationStatus.status.mockReset();
      f.operationStatus.status.mockResolvedValueOnce({
        outcome: expectedOutcome,
        contextRevision: BigInt(expectedRevision),
        originalRevision: 1n,
      });

      const result = await f
        .execute({
          ...f.body,
          kind,
        })
        .expect(200);

      expect(f.operationStatus.status).toHaveBeenCalledExactlyOnceWith({
        context: {
          cookieSlot: f.context.cookieSlot,
          credential: f.context.credential,
          expectedRevision: 1n,
        },
        recoveryCookieSlot: f.operation.cookieSlot,
        recoveryCredential: f.operation.credential,
        expectedKind: kind,
      });

      expect(result.body).toEqual({
        outcome: expectedOutcome,
        contextRevision: expectedRevision,
        originalRevision: '1',
      });

      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['set-cookie']).toBeUndefined();
    });

    it.each([
      {
        outcome: 'PENDING',
        kind: 'EMAIL_LOGIN',
        originalRevision: 1n,
        contextRevision: 1n,
      },
      {
        outcome: 'SESSION_COMMITTED',
        kind: 'EMAIL_LOGIN',
        originalRevision: 1n,
        contextRevision: 2n,
      },
      {
        outcome: 'ACCOUNT_COMMITTED',
        kind: 'GOOGLE_ENROLLMENT',
        originalRevision: 1n,
        contextRevision: 1n,
      },
      {
        outcome: 'REPLAY_REVOKED',
        kind: 'SESSION_REFRESH',
        originalRevision: 1n,
        contextRevision: 2n,
      },
      {
        outcome: 'ACKNOWLEDGED',
        kind: 'EMAIL_LOGIN',
        originalRevision: 1n,
        contextRevision: 2n,
      },
      {
        outcome: 'RECOVERED',
        kind: 'EMAIL_LOGIN',
        originalRevision: 1n,
        contextRevision: 3n,
      },
      {
        outcome: 'HANDED_OFF',
        kind: 'GOOGLE_LOGIN',
        originalRevision: 1n,
        contextRevision: 1n,
      },
      {
        outcome: 'SUPERSEDED',
        kind: 'EMAIL_LOGIN',
        originalRevision: 1n,
        contextRevision: 3n,
      },
    ] as const)(
      'returns only public outcome $outcome',
      async ({ outcome, kind, originalRevision, contextRevision }) => {
        const f = await statusFixture();

        f.operationStatus.status.mockResolvedValueOnce({
          outcome,
          contextRevision,
          originalRevision,
          internalSecret: f.operation.credential,
          refreshToken: f.refresh.credential,
          userId: 'hidden-user',
          sessionId: 'hidden-session',
        });

        const result = await f
          .execute({
            ...f.body,
            kind,
          })
          .expect(200);

        expect(result.body).toEqual({
          outcome,
          contextRevision: contextRevision.toString(),
          originalRevision: originalRevision.toString(),
        });

        expect(result.headers['set-cookie']).toBeUndefined();
      },
    );

    it.each(['context', 'operation'] as const)(
      'rejects missing %s credentials',
      async (missing) => {
        const f = await statusFixture();

        await f
          .execute(
            f.body,
            missing === 'context' ? f.operationCookie : f.contextCookie,
          )
          .expect(401);

        expect(f.operationStatus.status).not.toHaveBeenCalled();
      },
    );

    it.each(['context', 'operation'] as const)(
      'rejects duplicate %s cookies',
      async (duplicate) => {
        const f = await statusFixture();

        const repeated =
          duplicate === 'context' ? f.contextCookie : f.operationCookie;

        await f.execute(f.body, f.cookie + '; ' + repeated).expect(401);

        expect(f.operationStatus.status).not.toHaveBeenCalled();
      },
    );

    it.each([
      'refreshSlot',
      'refreshToken',
      'accessToken',
      'contextCredential',
      'recoveryCredential',
      'operationId',
      'sessionId',
    ])('rejects unexpected field %s', async (field) => {
      const f = await statusFixture();

      await f
        .execute({
          ...f.body,
          [field]: 'unexpected',
        })
        .expect(400);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects unsupported operation kinds', async () => {
      const f = await statusFixture();

      await f
        .execute({
          ...f.body,
          kind: 'PASSWORD_RESET',
        })
        .expect(400);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects untrusted origins', async () => {
      const f = await statusFixture();

      await f
        .execute(f.body, f.cookie, 'https://untrusted.example')
        .expect(403);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects missing origins', async () => {
      const f = await statusFixture();

      await request(f.server)
        .post(prefix + 'operation/status')
        .set('Cookie', f.cookie)
        .send(f.body)
        .expect(403);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects duplicate JSON fields', async () => {
      const f = await statusFixture();

      const raw =
        JSON.stringify(f.body).slice(0, -1) + ',"contextRevision":"2"}';

      await request(f.server)
        .post(prefix + 'operation/status')
        .set('Origin', f.origin)
        .set('Cookie', f.cookie)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(400);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects non-JSON requests', async () => {
      const f = await statusFixture();

      await request(f.server)
        .post(prefix + 'operation/status')
        .set('Origin', f.origin)
        .set('Cookie', f.cookie)
        .type('form')
        .send(f.body)
        .expect(415);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects authorization headers', async () => {
      const f = await statusFixture();

      await f.execute().set('Authorization', 'Bearer unexpected').expect(400);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it('rejects query parameters', async () => {
      const f = await statusFixture();

      await f.execute().query({ unexpected: 'value' }).expect(400);

      expect(f.operationStatus.status).not.toHaveBeenCalled();
    });

    it.each(['', '-1', '01', '1.5', '9223372036854775808'])(
      'rejects invalid revision %s',
      async (revision) => {
        const f = await statusFixture();

        const result = await f.execute({
          ...f.body,
          contextRevision: revision,
        });

        expect([400, 401]).toContain(result.status);

        expect(f.operationStatus.status).not.toHaveBeenCalled();
      },
    );
  });
});

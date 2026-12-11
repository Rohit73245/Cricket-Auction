import { GoogleAuthenticationWorkflowService } from './google-authentication-workflow.service.js';
import { GoogleEnrollmentWorkflowService } from './google-enrollment-workflow.service.js';
import { GoogleIdentityResolutionService } from '../google/google-identity-resolution.service.js';

import { PasswordResetDeliveryService } from '../email/password-reset-delivery.service.js';

import {
  ForgotPasswordWorkflowService,
} from './forgot-password-workflow.service.js';

import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Module, Logger } from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { PrismaService } from '../../prisma.service.js';

import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';

import { PasswordHashService } from '../password/password-hash.service.js';
import { AccessTokenService } from '../jwt/access-token.service.js';
import { RefreshCookieService } from '../cookies/refresh-cookie.service.js';
import { AuthOriginGuard } from '../http/auth-origin.guard.js';
import { AuthRateLimitGuard } from '../rate-limit/auth-rate-limit.guard.js';

import { AccountCreationService } from '../account/account-creation.service.js';
import { AccountLookupService } from '../account/account-lookup.service.js';
import { AccountUpdateService } from '../account/account-update.service.js';

import { RefreshTokenService } from '../session/refresh-token.service.js';
import { SessionCreationService } from '../session/session-creation.service.js';
import { SessionLookupService } from '../session/session-lookup.service.js';
import { SessionRotationService } from '../session/session-rotation.service.js';
import { SessionRevocationService } from '../session/session-revocation.service.js';

import { AuthWorkflowModule } from './auth-workflow.module.js';

import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';
import { AccountEmailRateLimitService } from '../rate-limit/account-email-rate-limit.service.js';
import { AuthEmailModule } from '../email/auth-email.module.js';
import { EmailVerificationDeliveryService } from '../email/email-verification-delivery.service.js';
import { ResendVerificationWorkflowService, RESEND_VERIFICATION_RESPONSE } from './resend-verification-workflow.service.js';


const GOOGLE_WORKFLOW_PROBE = Symbol('GOOGLE_WORKFLOW_PROBE');

@Module({
  imports: [AuthWorkflowModule],
  providers: [{
    provide: GOOGLE_WORKFLOW_PROBE,
    inject: [
      GoogleAuthenticationWorkflowService,
      GoogleEnrollmentWorkflowService,
    ],
    useFactory: (
      authentication: GoogleAuthenticationWorkflowService,
      enrollment: GoogleEnrollmentWorkflowService,
    ) => ({ authentication, enrollment }),
  }],
})
class GoogleWorkflowProbeModule {}

const RESEND_PROBE = Symbol('RESEND_PROBE');

@Module({
  imports: [AuthWorkflowModule],
  providers: [{
    provide: RESEND_PROBE,
    inject: [ResendVerificationWorkflowService],
    useFactory: (service: ResendVerificationWorkflowService) => service,
  }],
})
class ResendProbeModule {}

const TEST_AUTH_CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const AUTH_PROVIDERS = [
  PasswordHashService,
  AccessTokenService,
  RefreshCookieService,
  AuthOriginGuard,
  AuthRateLimitGuard,
] as const;

const ACCOUNT_PROVIDERS = [
  AccountCreationService,
  AccountLookupService,
  AccountUpdateService,
] as const;

const SESSION_PROVIDERS = [
  RefreshTokenService,
  SessionCreationService,
  SessionLookupService,
  SessionRotationService,
  SessionRevocationService,
] as const;

const WORKFLOW_PROVIDERS = [
  ...AUTH_PROVIDERS,
  ...ACCOUNT_PROVIDERS,
  ...SESSION_PROVIDERS,
] as const;

const WORKFLOW_PROBE = Symbol('WORKFLOW_PROBE');

// Test-only replacement for the workflow module.
// Uses the real module's import metadata, with a probe
// provider to verify access to exported dependencies.

@Module({
  imports: Reflect.getMetadata(
    'imports',
    AuthWorkflowModule,
  ),
  providers: [
    {
      provide: WORKFLOW_PROBE,
      inject: [...WORKFLOW_PROVIDERS],
      useFactory: (...services: unknown[]) => services,
    },
  ],
})
class WorkflowProbeModule {}

function createPrismaMock() {
  const forbidden = () => {
    throw new Error(
      'Database operations are forbidden in workflow DI tests',
    );
  };

  return {
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    $transaction: vi.fn(forbidden),
  };
}

describe('AuthWorkflowModule runtime integration', () => {
  let testingModule: TestingModule | undefined;

  let prisma: ReturnType<typeof createPrismaMock>;

  beforeEach(async () => {
    prisma = createPrismaMock();

    testingModule = await Test.createTestingModule({
      imports: [
        AuthWorkflowModule,
        WorkflowProbeModule,
        ResendProbeModule,
        GoogleWorkflowProbeModule,
      ],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(TEST_AUTH_CONFIG)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
  });

  afterEach(async () => {
    try {
      await testingModule?.close();

      for (const operation of Object.values(prisma)) {
        expect(operation).not.toHaveBeenCalled();
      }
    } finally {
      vi.restoreAllMocks();
      testingModule = undefined;
    }
  });

  function context(): TestingModule {
    if (!testingModule) {
      throw new Error('Testing module not initialized');
    }

    return testingModule;
  }

  it('compiles the real workflow module', () => {
    expect(
      context().select(AuthWorkflowModule),
    ).toBeDefined();
  });

  it('initializes and closes without database access', async () => {
    await context().init();

    expect(prisma.$connect).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('uses the overridden Prisma provider', () => {
    expect(
      context().get(PrismaService),
    ).toBe(prisma);
  });

  it('uses the synthetic authentication configuration', () => {
    expect(
      context().get(AUTH_CONFIG),
    ).toBe(TEST_AUTH_CONFIG);
  });

  it.each(AUTH_PROVIDERS)(
    'resolves authentication provider %s',
    (provider) => {
      const instance = context()
        .select(AuthModule)
        .get(provider, { strict: true });

      expect(instance).toBeInstanceOf(provider);
    },
  );

  it.each(ACCOUNT_PROVIDERS)(
    'resolves account provider %s',
    (provider) => {
      const instance = context()
        .select(AccountModule)
        .get(provider, { strict: true });

      expect(instance).toBeInstanceOf(provider);
    },
  );

  it.each(SESSION_PROVIDERS)(
    'resolves session provider %s',
    (provider) => {
      const instance = context()
        .select(SessionModule)
        .get(provider, { strict: true });

      expect(instance).toBeInstanceOf(provider);
    },
  );

  it('injects all thirteen exported providers into a workflow consumer', () => {
    const services = context()
      .select(WorkflowProbeModule)
      .get<unknown[]>(WORKFLOW_PROBE, { strict: true });

    expect(services).toHaveLength(13);

    WORKFLOW_PROVIDERS.forEach((provider, index) => {
      expect(services[index]).toBeInstanceOf(provider);
    });
  });

  it('shares the same provider instances with the workflow consumer', () => {
    const services = context()
      .select(WorkflowProbeModule)
      .get<unknown[]>(WORKFLOW_PROBE, { strict: true });

    const groups = [
      {
        module: AuthModule,
        providers: AUTH_PROVIDERS,
      },
      {
        module: AccountModule,
        providers: ACCOUNT_PROVIDERS,
      },
      {
        module: SessionModule,
        providers: SESSION_PROVIDERS,
      },
    ];

    let index = 0;

    for (const group of groups) {
      const moduleContext = context().select(group.module);

      for (const provider of group.providers) {
        expect(services[index]).toBe(
          moduleContext.get(provider, { strict: true }),
        );

        index += 1;
      }
    }

    expect(index).toBe(13);
  });

  function resendWorkflow(): ResendVerificationWorkflowService {
    return context()
      .select(AuthWorkflowModule)
      .get(ResendVerificationWorkflowService, { strict: true });
  }

  function resendFixture() {
    const userId = '12345678-1234-4234-8234-123456789abc';

    const accounts = context()
      .select(AccountModule)
      .get(AccountLookupService, { strict: true });

    const limiter = context()
      .select(AuthRateLimitModule)
      .get(AccountEmailRateLimitService, { strict: true });

    const delivery = context()
      .select(AuthEmailModule)
      .get(EmailVerificationDeliveryService, { strict: true });

    const lookup = vi.spyOn(accounts, 'findForAuthentication')
      .mockResolvedValue({
        id: userId,
        emailVerifiedAt: null,
      } as unknown as NonNullable<
        Awaited<ReturnType<AccountLookupService['findForAuthentication']>>
      >);

    const send = vi.spyOn(delivery, 'deliver')
      .mockResolvedValue({ kind: 'SENT' });

    const limit = vi.spyOn(limiter, 'assertAllowed');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    return { userId, lookup, send, limit, warn, limiter };
  }

  it('exports the real resend workflow to a consuming module', () => {
    const exported = context()
      .select(ResendProbeModule)
      .get(RESEND_PROBE, { strict: true });

    expect(exported).toBe(resendWorkflow());
    expect(exported).toBeInstanceOf(ResendVerificationWorkflowService);
  });

  it('uses the shared account lookup, limiter and delivery providers', async () => {
    const f = resendFixture();

    expect(await resendWorkflow().resend('PLAYER@EXAMPLE.COM'))
      .toBe(RESEND_VERIFICATION_RESPONSE);

    expect(f.lookup)
      .toHaveBeenCalledExactlyOnceWith('player@example.com');

    expect(f.limit)
      .toHaveBeenCalledExactlyOnceWith('resendVerification', f.userId);

    expect(f.send).toHaveBeenCalledExactlyOnceWith(f.userId);
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('enforces the real three-request account limit', async () => {
    const f = resendFixture();

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        resendWorkflow().resend('player@example.com'),
      ),
    );

    expect(results.every(
      (result) => result === RESEND_VERIFICATION_RESPONSE,
    )).toBe(true);

    expect(f.limit).toHaveBeenCalledTimes(10);
    expect(f.send).toHaveBeenCalledTimes(3);
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('shares counters with the existing account limiter', async () => {
    const f = resendFixture();

    await f.limiter.assertAllowed('resendVerification', f.userId);
    await f.limiter.assertAllowed('resendVerification', f.userId);
    await f.limiter.assertAllowed('resendVerification', f.userId);

    expect(await resendWorkflow().resend('player@example.com'))
      .toBe(RESEND_VERIFICATION_RESPONSE);

    expect(f.send).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('keeps verification and resend account limits independent', async () => {
    const f = resendFixture();

    for (let index = 0; index < 10; index += 1) {
      await f.limiter.assertAllowed('verifyEmail', f.userId);
    }

    expect(await resendWorkflow().resend('player@example.com'))
      .toBe(RESEND_VERIFICATION_RESPONSE);

    expect(f.send).toHaveBeenCalledExactlyOnceWith(f.userId);
  });

  it('returns the generic response for unknown accounts', async () => {
    const f = resendFixture();
    f.lookup.mockResolvedValue(null);

    expect(await resendWorkflow().resend('player@example.com'))
      .toBe(RESEND_VERIFICATION_RESPONSE);

    expect(f.limit).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('preserves the generic response on delivery failure', async () => {
    const f = resendFixture();
    f.send.mockResolvedValue({ kind: 'DELIVERY_FAILED' });

    expect(await resendWorkflow().resend('player@example.com'))
      .toBe(RESEND_VERIFICATION_RESPONSE);

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it('resolves the forgot-password workflow provider', () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    const workflow = testingModule.get(
      ForgotPasswordWorkflowService,
    );

    expect(workflow).toBeInstanceOf(
      ForgotPasswordWorkflowService,
    );
  });

  it('shares the registered forgot-password workflow instance', () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    expect(
      testingModule.select(AuthWorkflowModule).get(
        ForgotPasswordWorkflowService,
        { strict: true },
      ),
    ).toBe(
      testingModule.get(ForgotPasswordWorkflowService),
    );
  });

  it('uses the shared account lookup provider for password recovery', () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    const workflow = testingModule.get(
      ForgotPasswordWorkflowService,
    );

    expect(
      Reflect.get(workflow, 'accounts'),
    ).toBe(testingModule.get(AccountLookupService));
  });

  it('uses the shared account rate limiter for password recovery', () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    const workflow = testingModule.get(
      ForgotPasswordWorkflowService,
    );

    expect(
      Reflect.get(workflow, 'accountRateLimit'),
    ).toBe(testingModule.get(AccountEmailRateLimitService));
  });

  it('uses the shared password reset delivery provider', () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    const workflow = testingModule.get(
      ForgotPasswordWorkflowService,
    );

    expect(
      Reflect.get(workflow, 'delivery'),
    ).toBe(testingModule.get(PasswordResetDeliveryService));
  });

  it('returns the generic recovery response for invalid input', async () => {
    if (!testingModule) {
      throw new Error('Testing module was not initialized.');
    }

    const workflow = testingModule.get(
      ForgotPasswordWorkflowService,
    );

    const result = await workflow.request(null);

    expect(result).toEqual({
      message:
        'If an eligible account exists, a password reset email will be sent.',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('resolves the real Google authentication workflow', () => {
    const workflow = context()
      .select(AuthWorkflowModule)
      .get(GoogleAuthenticationWorkflowService, { strict: true });

    expect(workflow).toBeInstanceOf(
      GoogleAuthenticationWorkflowService,
    );
  });

  it('resolves the real Google enrollment workflow', () => {
    const workflow = context()
      .select(AuthWorkflowModule)
      .get(GoogleEnrollmentWorkflowService, { strict: true });

    expect(workflow).toBeInstanceOf(
      GoogleEnrollmentWorkflowService,
    );
  });

  it('resolves the private Google identity provider', () => {
    const identity = context()
      .select(AuthWorkflowModule)
      .get(GoogleIdentityResolutionService, { strict: true });

    expect(identity).toBeInstanceOf(
      GoogleIdentityResolutionService,
    );
  });

  it('exports the same Google workflow instances to consumers', () => {
    const exported = context()
      .select(GoogleWorkflowProbeModule)
      .get<{
        authentication: GoogleAuthenticationWorkflowService;
        enrollment: GoogleEnrollmentWorkflowService;
      }>(GOOGLE_WORKFLOW_PROBE, { strict: true });

    const workflowModule = context().select(AuthWorkflowModule);

    expect(exported.authentication).toBe(
      workflowModule.get(
        GoogleAuthenticationWorkflowService,
        { strict: true },
      ),
    );

    expect(exported.enrollment).toBe(
      workflowModule.get(
        GoogleEnrollmentWorkflowService,
        { strict: true },
      ),
    );
  });
});

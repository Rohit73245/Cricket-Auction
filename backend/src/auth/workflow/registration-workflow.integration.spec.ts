import 'reflect-metadata';

import {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import {
  AccountLoginRateLimitModule,
} from '../rate-limit/account-login-rate-limit.module.js';

import {
  AccountLoginReservationService,
} from '../rate-limit/account-login-reservation.service.js';

import {
  AccountLoginFailureService,
} from '../rate-limit/account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from '../rate-limit/account-login-release.service.js';


import { randomBytes } from 'node:crypto';
import { Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Prisma } from '../../../generated/prisma/client.js';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { PrismaService } from '../../prisma.service.js';

import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';

import { AccountCreationService } from '../account/account-creation.service.js';
import { OWN_ACCOUNT_SELECT } from '../account/account-selection.policy.js';
import { PasswordHashService } from '../password/password-hash.service.js';

import { AccessTokenService } from '../jwt/access-token.service.js';
import { RefreshTokenService } from '../session/refresh-token.service.js';
import { SessionCreationService } from '../session/session-creation.service.js';

import type { RegisterDto } from '../dto/register.dto.js';

import { AuthWorkflowModule } from './auth-workflow.module.js';
import { RegistrationWorkflowService } from './registration-workflow.service.js';

const TEST_CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const PASSWORD = ' SyntheticRegistrationPassword123! ';

const INPUT: RegisterDto = Object.freeze({
  fullName: ' Synthetic Account ',
  username: 'SyntheticUser',
  email: ' SYNTHETIC@EXAMPLE.COM ',
  password: PASSWORD,
  confirmPassword: PASSWORD,
});

// Canonically encoded synthetic fixture.
// This is not a real password hash for authentication.
const HASH = [
  '',
  'argon2id',
  'v=19',
  'm=65536,t=3,p=1',
  Buffer.alloc(16, 1).toString('base64').replace(/=+$/, ''),
  Buffer.alloc(32, 2).toString('base64').replace(/=+$/, ''),
].join('$');

const RECORD = Object.freeze({
  id: '12345678-1234-4234-8234-123456789abc',
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  usernameNormalized: 'syntheticuser',
  email: 'synthetic@example.com',
  emailVerifiedAt: null,
  passwordHash: HASH,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
});

const EXPECTED_ACCOUNT = {
  id: RECORD.id,
  fullName: RECORD.fullName,
  username: RECORD.username,
  email: RECORD.email,
  emailVerified: false,
  createdAt: RECORD.createdAt.toISOString(),
  updatedAt: RECORD.updatedAt.toISOString(),
};

const REGISTRATION_PROBE = Symbol('REGISTRATION_PROBE');

@Module({
  imports: [AuthWorkflowModule],
  providers: [
    {
      provide: REGISTRATION_PROBE,
      inject: [RegistrationWorkflowService],
      useFactory: (service: RegistrationWorkflowService) => service,
    },
  ],
})
class RegistrationConsumerModule {}

function createPrismaMock() {
  const forbidden = () => {
    throw new Error('Unexpected registration database operation');
  };

  return {
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    $transaction: vi.fn(forbidden),

    user: {
      create: vi.fn().mockResolvedValue(RECORD),
      findUnique: vi.fn(forbidden),
      update: vi.fn(forbidden),
      delete: vi.fn(forbidden),
    },

    authSession: {
      create: vi.fn(forbidden),
      update: vi.fn(forbidden),
    },

    authToken: {
      create: vi.fn(forbidden),
    },

    authIdentity: {
      create: vi.fn(forbidden),
    },

    authRefreshTokenHistory: {
      create: vi.fn(forbidden),
    },
  };
}

describe('Registration workflow runtime integration', () => {
  let module: TestingModule | undefined;
  let prisma: ReturnType<typeof createPrismaMock>;

  function context(): TestingModule {
    if (!module) {
      throw new Error('Missing registration testing module');
    }

    return module;
  }

  function workflow(): RegistrationWorkflowService {
    return context()
      .select(RegistrationConsumerModule)
      .get<RegistrationWorkflowService>(
        REGISTRATION_PROBE,
        { strict: true },
      );
  }

  function passwords(): PasswordHashService {
    return context()
      .select(AuthModule)
      .get(PasswordHashService, { strict: true });
  }

  function creation(): AccountCreationService {
    return context()
      .select(AccountModule)
      .get(AccountCreationService, { strict: true });
  }

  beforeEach(async () => {
    prisma = createPrismaMock();

    module = await Test.createTestingModule({
      imports: [RegistrationConsumerModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(TEST_CONFIG)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(EmailVerificationDeliveryService)
      .useValue({
        deliver: vi.fn().mockResolvedValue(undefined),
      })
      .compile();

    await module.init();

    vi.spyOn(passwords(), 'hashPassword')
      .mockResolvedValue(HASH);
  });

  afterEach(async () => {
    try {
      await module?.close();

      const forbiddenOperations = [
        prisma.$connect,
        prisma.$disconnect,
        prisma.$queryRaw,
        prisma.$executeRaw,
        prisma.$transaction,
        prisma.user.findUnique,
        prisma.user.update,
        prisma.user.delete,
        prisma.authSession.create,
        prisma.authSession.update,
        prisma.authToken.create,
        prisma.authIdentity.create,
        prisma.authRefreshTokenHistory.create,
      ];

      for (const operation of forbiddenOperations) {
        expect(operation).not.toHaveBeenCalled();
      }
    } finally {
      module = undefined;
      vi.restoreAllMocks();
    }
  });

  it('compiles and initializes the real workflow module', () => {
    expect(context().select(AuthWorkflowModule)).toBeDefined();
    expect(context().get(PrismaService)).toBe(prisma);
    expect(context().get(AUTH_CONFIG)).toBe(TEST_CONFIG);

    const limiterModule = context().select(
      AccountLoginRateLimitModule,
    );

    expect(
      limiterModule.get(
        AccountLoginReservationService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginReservationService);

    expect(
      limiterModule.get(
        AccountLoginFailureService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginFailureService);

    expect(
      limiterModule.get(
        AccountLoginReleaseService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginReleaseService);
  });

  it('resolves the real registration workflow provider', () => {
    const service = context()
      .select(AuthWorkflowModule)
      .get(RegistrationWorkflowService, { strict: true });

    expect(service).toBeInstanceOf(RegistrationWorkflowService);
  });

  it('exports registration to a consumer importing only the workflow module', () => {
    expect(workflow()).toBeInstanceOf(RegistrationWorkflowService);
  });

  it('shares the same registration provider instance with the consumer', () => {
    expect(workflow()).toBe(
      context()
        .select(AuthWorkflowModule)
        .get(RegistrationWorkflowService, { strict: true }),
    );
  });

  it('requests verification delivery after account persistence', async () => {
    const delivery = context().get(EmailVerificationDeliveryService);

    const result = await workflow().register(INPUT);

    expect(delivery.deliver).toHaveBeenCalledOnce();
    expect(delivery.deliver).toHaveBeenCalledWith(result.id);

    expect(prisma.user.create.mock.invocationCallOrder[0])
      .toBeLessThan(
        vi.mocked(delivery.deliver).mock.invocationCallOrder[0],
      );

    expect(result).toStrictEqual(EXPECTED_ACCOUNT);
  });

  it('delegates to the real shared account creation service', async () => {
    const spy = vi.spyOn(creation(), 'createPasswordAccount');

    await workflow().register(INPUT);

    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith(INPUT);
    expect(spy.mock.calls[0][0]).toBe(INPUT);
    expect(prisma.user.create).toHaveBeenCalledOnce();
  });

  it('returns the exact safe frozen account response', async () => {
    const result = await workflow().register(INPUT);

    expect(result).toStrictEqual(EXPECTED_ACCOUNT);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('normalizes account fields before persistence', async () => {
    await workflow().register(INPUT);

    expect(prisma.user.create).toHaveBeenCalledOnce();

    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        fullName: 'Synthetic Account',
        username: 'SyntheticUser',
        usernameNormalized: 'syntheticuser',
        email: 'synthetic@example.com',
        passwordHash: HASH,
        emailVerifiedAt: null,
      },
      select: OWN_ACCOUNT_SELECT,
    });
  });

  it('preserves the exact password and hashes before persistence', async () => {
    await workflow().register(INPUT);

    expect(passwords().hashPassword).toHaveBeenCalledOnce();
    expect(passwords().hashPassword).toHaveBeenCalledWith(PASSWORD);

    const hashOrder = vi.mocked(passwords().hashPassword)
      .mock.invocationCallOrder[0];

    const createOrder = prisma.user.create
      .mock.invocationCallOrder[0];

    expect(hashOrder).toBeLessThan(createOrder);

    expect(JSON.stringify(prisma.user.create.mock.calls))
      .not.toContain(PASSWORD);
  });

  it('creates an email-unverified account', async () => {
    const result = await workflow().register(INPUT);

    expect(result.emailVerified).toBe(false);

    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          emailVerifiedAt: null,
        }),
      }),
    );
  });

  it('excludes sensitive and internal fields from a wider database record', async () => {
    const result = await workflow().register(INPUT);

    expect(Object.keys(result).sort()).toEqual(
      Object.keys(EXPECTED_ACCOUNT).sort(),
    );

    for (const field of [
      'password',
      'confirmPassword',
      'passwordHash',
      'usernameNormalized',
      'emailVerifiedAt',
      'accessToken',
      'refreshToken',
      'sessionId',
      'role',
      'permissions',
    ]) {
      expect(result).not.toHaveProperty(field);
    }

    expect(JSON.stringify(result)).not.toContain(HASH);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  });

  it('rejects invalid account details before hashing or persistence', async () => {
    await expect(
      workflow().register({
        ...INPUT,
        username: 'invalid username',
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Invalid authentication request.',
    });

    expect(passwords().hashPassword).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('rejects mismatched passwords without hashing or persistence', async () => {
    await expect(
      workflow().register({
        ...INPUT,
        confirmPassword: PASSWORD.trim(),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Invalid authentication request.',
    });

    expect(passwords().hashPassword).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('sanitizes hashing failures and prevents persistence', async () => {
    vi.mocked(passwords().hashPassword).mockRejectedValueOnce(
      new Error('Synthetic private hashing diagnostic'),
    );

    await expect(
      workflow().register(INPUT),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(passwords().hashPassword).toHaveBeenCalledOnce();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('maps duplicate account persistence errors to a generic conflict', async () => {
    prisma.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Synthetic private uniqueness diagnostic',
        {
          code: 'P2002',
          clientVersion: 'test',
          meta: { target: ['email'] },
        },
      ),
    );

    await expect(
      workflow().register(INPUT),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Unable to create account with the supplied details.',
    });

    expect(passwords().hashPassword).toHaveBeenCalledOnce();
    expect(prisma.user.create).toHaveBeenCalledOnce();
  });

  it('sanitizes unexpected persistence failures without retrying', async () => {
    prisma.user.create.mockRejectedValueOnce(
      new Error('Synthetic private database diagnostic'),
    );

    await expect(
      workflow().register(INPUT),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable. Please try again.',
    });

    expect(passwords().hashPassword).toHaveBeenCalledOnce();
    expect(prisma.user.create).toHaveBeenCalledOnce();
  });

  it('does not create sessions or issue login credentials', async () => {
    const sessions = context()
      .select(SessionModule)
      .get(SessionCreationService, { strict: true });

    const accessTokens = context()
      .select(AuthModule)
      .get(AccessTokenService, { strict: true });

    const sessionSpy = vi.spyOn(
      sessions,
      'createForVerifiedPassword',
    );

    const reservationSessionSpy = vi.spyOn(
      sessions,
      'createForVerifiedPasswordWithReservation',
    );

    const limiterModule = context().select(
      AccountLoginRateLimitModule,
    );

    const reserveSpy = vi.spyOn(
      limiterModule.get(
        AccountLoginReservationService,
        { strict: true },
      ),
      'reserve',
    );

    const failureSpy = vi.spyOn(
      limiterModule.get(
        AccountLoginFailureService,
        { strict: true },
      ),
      'recordFailure',
    );

    const releaseSpy = vi.spyOn(
      limiterModule.get(
        AccountLoginReleaseService,
        { strict: true },
      ),
      'releaseReservation',
    );

    const accessSpy = vi.spyOn(accessTokens, 'issue');

    expect(
      context()
        .select(SessionModule)
        .get(RefreshTokenService, { strict: true }),
    ).toBeInstanceOf(RefreshTokenService);

    const result = await workflow().register(INPUT);

    expect(sessionSpy).not.toHaveBeenCalled();
    expect(reservationSessionSpy).not.toHaveBeenCalled();
    expect(reserveSpy).not.toHaveBeenCalled();
    expect(failureSpy).not.toHaveBeenCalled();
    expect(releaseSpy).not.toHaveBeenCalled();
    expect(accessSpy).not.toHaveBeenCalled();
    expect(prisma.authSession.create).not.toHaveBeenCalled();
    expect(prisma.authToken.create).not.toHaveBeenCalled();
    expect(prisma.authRefreshTokenHistory.create).not.toHaveBeenCalled();
    expect(result).toStrictEqual(EXPECTED_ACCOUNT);
  });
});

import {
  PasswordResetDeliveryService,
} from './password-reset-delivery.service.js';

import {
  Inject,
  Injectable,
  Module,
} from '@nestjs/common';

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

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import { randomBytes } from 'node:crypto';

import {
  AuthModule,
} from '../auth.module.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  PasswordResetIssuanceService,
} from '../token/password-reset-issuance.service.js';

import {
  PasswordResetConsumptionService,
} from '../token/password-reset-consumption.service.js';

import {
  AuthRateLimitModule,
} from '../rate-limit/auth-rate-limit.module.js';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  AuthTokenModule,
} from '../token/auth-token.module.js';

import {
  OneTimeTokenService,
} from '../token/one-time-token.service.js';

import {
  EmailVerificationIssuanceService,
} from '../token/email-verification-issuance.service.js';

import {
  EmailVerificationConsumptionService,
} from '../token/email-verification-consumption.service.js';

import {
  AuthEmailModule,
} from './auth-email.module.js';

import {
  AuthEmailTransportService,
} from './auth-email-transport.service.js';

import {
  AuthEmailTemplateService,
} from './auth-email-template.service.js';

import {
  EmailVerificationDeliveryService,
} from './email-verification-delivery.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const CONFIG = parseAuthConfig({
  NODE_ENV: 'production',
  FRONTEND_URL: 'https://auction.example.test',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'true',
});

@Injectable()
class ModuleConsumer {
  constructor(
    @Inject(OneTimeTokenService)
    readonly tokens: OneTimeTokenService,

    @Inject(EmailVerificationIssuanceService)
    readonly issuance: EmailVerificationIssuanceService,

    @Inject(EmailVerificationConsumptionService)
    readonly consumption: EmailVerificationConsumptionService,

    @Inject(AuthEmailTransportService)
    readonly transport: AuthEmailTransportService,

    @Inject(AuthEmailTemplateService)
    readonly templates: AuthEmailTemplateService,

    @Inject(AccountEmailRateLimitService)
    readonly limiter: AccountEmailRateLimitService,

    @Inject(EmailVerificationDeliveryService)
    readonly delivery: EmailVerificationDeliveryService,

    @Inject(PasswordResetIssuanceService)
    readonly resetIssuance: PasswordResetIssuanceService,

    @Inject(PasswordResetConsumptionService)
    readonly resetConsumption: PasswordResetConsumptionService,

    @Inject(PasswordResetDeliveryService)
    readonly resetDelivery: PasswordResetDeliveryService,
  ) {}
}

@Module({
  imports: [
    AuthTokenModule,
    AuthEmailModule,
    AuthRateLimitModule,
  ],
  providers: [ModuleConsumer],
})
class ConsumerModule {}

describe('Authentication email and token modules', () => {
  let module: TestingModule;
  let consumer: ModuleConsumer;

  const prisma = {
    $transaction: vi.fn(),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    module = await Test.createTestingModule({
      imports: [ConsumerModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue(CONFIG)
      .compile();

    consumer = module.get(ModuleConsumer);
  });

  afterEach(async () => {
    await module?.close();
    vi.restoreAllMocks();
  });

  it('exports the password reset delivery service', () => {
    expect(consumer.resetDelivery).toBeInstanceOf(
      PasswordResetDeliveryService,
    );
  });

  it('shares the exported password reset delivery instance', () => {
    expect(
      module.select(AuthEmailModule).get(
        PasswordResetDeliveryService,
        { strict: true },
      ),
    ).toBe(consumer.resetDelivery);
  });

  it('uses the shared password reset issuance provider', () => {
    expect(
      Reflect.get(consumer.resetDelivery, 'issuance'),
    ).toBe(consumer.resetIssuance);
  });

  it('uses the shared email template provider', () => {
    const templates = module.select(AuthEmailModule).get(
      AuthEmailTemplateService,
      { strict: true },
    );

    expect(
      Reflect.get(consumer.resetDelivery, 'templates'),
    ).toBe(templates);
  });

  it('uses the shared email transport provider', () => {
    const transport = module.select(AuthEmailModule).get(
      AuthEmailTransportService,
      { strict: true },
    );

    expect(
      Reflect.get(consumer.resetDelivery, 'transport'),
    ).toBe(transport);
  });

  it('keeps password reset and email verification delivery separate', () => {
    expect(consumer.resetDelivery).not.toBe(
      consumer.delivery,
    );

    expect(
      Reflect.get(consumer.resetDelivery, 'issuance'),
    ).not.toBe(
      Reflect.get(consumer.delivery, 'issuance'),
    );

    expect(
      Reflect.get(consumer.resetDelivery, 'transport'),
    ).toBe(
      Reflect.get(consumer.delivery, 'transport'),
    );
  });

  it('exports the password reset issuance service', () => {
    expect(consumer.resetIssuance).toBeInstanceOf(
      PasswordResetIssuanceService,
    );
  });

  it('exports the password reset consumption service', () => {
    expect(consumer.resetConsumption).toBeInstanceOf(
      PasswordResetConsumptionService,
    );
  });

  it('shares the exported reset issuance instance', () => {
    expect(
      module.select(AuthTokenModule).get(
        PasswordResetIssuanceService,
        { strict: true },
      ),
    ).toBe(consumer.resetIssuance);
  });

  it('shares the exported reset consumption instance', () => {
    expect(
      module.select(AuthTokenModule).get(
        PasswordResetConsumptionService,
        { strict: true },
      ),
    ).toBe(consumer.resetConsumption);
  });

  it('reuses the existing authentication password hashing provider', () => {
    const passwords = module.select(AuthModule).get(
      PasswordHashService,
      { strict: true },
    );

    expect(passwords).toBeInstanceOf(PasswordHashService);

    expect(
      Reflect.get(consumer.resetConsumption, 'passwords'),
    ).toBe(passwords);
  });

  it('shares token, configuration, Prisma and rate limit dependencies', () => {
    expect(
      Reflect.get(consumer.resetIssuance, 'prisma'),
    ).toBe(prisma);

    expect(
      Reflect.get(consumer.resetConsumption, 'prisma'),
    ).toBe(prisma);

    expect(
      Reflect.get(consumer.resetIssuance, 'tokens'),
    ).toBe(consumer.tokens);

    expect(
      Reflect.get(consumer.resetConsumption, 'tokens'),
    ).toBe(consumer.tokens);

    expect(
      Reflect.get(consumer.resetIssuance, 'config'),
    ).toBe(CONFIG);

    expect(
      Reflect.get(consumer.resetConsumption, 'accountRateLimit'),
    ).toBe(consumer.limiter);
  });

  it('compiles the complete module dependency graph', () => {
    expect(module).toBeDefined();
    expect(consumer).toBeInstanceOf(ModuleConsumer);
  });

  it('exports the one-time token service', () => {
    expect(consumer.tokens).toBeInstanceOf(
      OneTimeTokenService,
    );
  });

  it('exports the email verification issuance service', () => {
    expect(consumer.issuance).toBeInstanceOf(
      EmailVerificationIssuanceService,
    );
  });

  it('exports the email verification consumption service', () => {
    expect(consumer.consumption).toBeInstanceOf(
      EmailVerificationConsumptionService,
    );
  });

  it('exports the secure email transport service', () => {
    expect(consumer.transport).toBeInstanceOf(
      AuthEmailTransportService,
    );
  });

  it('exports the secure email template service', () => {
    expect(consumer.templates).toBeInstanceOf(
      AuthEmailTemplateService,
    );
  });

  it('uses the shared Prisma provider', () => {
    expect(module.get(PrismaService)).toBe(prisma);
  });

  it('uses the shared authentication configuration', () => {
    expect(module.get(AUTH_CONFIG)).toBe(CONFIG);
  });

  it('shares the exported token service instance', () => {
    expect(module.get(OneTimeTokenService)).toBe(
      consumer.tokens,
    );
  });

  it('shares the exported issuance service instance', () => {
    expect(
      module.get(EmailVerificationIssuanceService),
    ).toBe(consumer.issuance);
  });

  it('shares the exported consumption service instance', () => {
    expect(
      module.get(EmailVerificationConsumptionService),
    ).toBe(consumer.consumption);
  });

  it('shares the exported transport service instance', () => {
    expect(module.get(AuthEmailTransportService)).toBe(
      consumer.transport,
    );
  });

  it('shares the exported template service instance', () => {
    expect(module.get(AuthEmailTemplateService)).toBe(
      consumer.templates,
    );
  });

  it('shares the account email rate limiter', () => {
    expect(
      module.get(AccountEmailRateLimitService),
    ).toBe(consumer.limiter);
  });

  it('enforces shared verification rate-limit counters', async () => {
    const limiter = module.get(
      AccountEmailRateLimitService,
    );

    for (let i = 0; i < 5; i++) {
      await limiter.assertAllowed(
        'verifyEmail',
        USER_ID,
      );

      await consumer.limiter.assertAllowed(
        'verifyEmail',
        USER_ID,
      );
    }

    await expect(
      consumer.limiter.assertAllowed(
        'verifyEmail',
        USER_ID,
      ),
    ).rejects.toMatchObject({
      status: 429,
    });
  });

  it('keeps resend and verification counters independent', async () => {
    for (let i = 0; i < 3; i++) {
      await consumer.limiter.assertAllowed(
        'resendVerification',
        USER_ID,
      );
    }

    await expect(
      consumer.limiter.assertAllowed(
        'resendVerification',
        USER_ID,
      ),
    ).rejects.toMatchObject({
      status: 429,
    });

    await expect(
      consumer.limiter.assertAllowed(
        'verifyEmail',
        USER_ID,
      ),
    ).resolves.toBeUndefined();
  });

  it('builds an email using the injected token and template services', () => {
    const generated = consumer.tokens.generate(
      'EMAIL_VERIFICATION',
    );

    const message = consumer.templates.build(
      'EMAIL_VERIFICATION',
      {
        to: 'recipient@example.test',
        token: generated.token,
        expiresAt: new Date(
          Date.now() + 60000,
        ).toISOString(),
      },
    );

    expect(message.text).toContain(
      CONFIG.frontendOrigin + '/auth/verify-email#token=',
    );

    expect(message.text).toContain(generated.token);

    expect(message.text).not.toContain(
      generated.tokenHash,
    );
  });

  it('rejects malformed verification tokens before database access', async () => {
    await expect(
      consumer.consumption.consume('invalid-token'),
    ).rejects.toMatchObject({
      status: 400,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid issuance identity before database access', async () => {
    await expect(
      consumer.issuance.issue('invalid-user-id'),
    ).rejects.toMatchObject({
      status: 503,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('fails safely when SMTP is not configured', async () => {
    await expect(
      consumer.transport.send({
        to: 'recipient@example.test',
        subject: 'Synthetic test message',
        text: 'Synthetic test content',
      }),
    ).rejects.toMatchObject({
      status: 503,
    });
  });

  it('exports the verification delivery service', () => {
    expect(consumer.delivery).toBeInstanceOf(
      EmailVerificationDeliveryService,
    );
  });

  it('shares the exported delivery service instance', () => {
    expect(
      module.get(EmailVerificationDeliveryService),
    ).toBe(consumer.delivery);
  });

  it('uses the shared issuance provider for delivery', async () => {
    const issue = vi.spyOn(
      consumer.issuance,
      'issue',
    ).mockResolvedValueOnce({
      kind: 'NOT_ELIGIBLE',
    });

    const build = vi.spyOn(
      consumer.templates,
      'build',
    );

    const send = vi.spyOn(
      consumer.transport,
      'send',
    );

    await expect(
      consumer.delivery.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'NOT_ELIGIBLE',
    });

    expect(issue).toHaveBeenCalledWith(USER_ID);
    expect(build).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('preserves cooldown through the registered delivery service', async () => {
    vi.spyOn(
      consumer.issuance,
      'issue',
    ).mockResolvedValueOnce({
      kind: 'COOLDOWN',
    });

    const send = vi.spyOn(
      consumer.transport,
      'send',
    );

    await expect(
      consumer.delivery.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'COOLDOWN',
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('connects the shared issuance, template and transport providers', async () => {
    const generated = consumer.tokens.generate(
      'EMAIL_VERIFICATION',
    );

    const expiresAt = new Date(
      Date.now() + 60000,
    ).toISOString();

    vi.spyOn(
      consumer.issuance,
      'issue',
    ).mockResolvedValueOnce({
      kind: 'ISSUED',
      userId: USER_ID,
      email: 'recipient@example.test',
      token: generated.token,
      expiresAt,
    });

    const build = vi.spyOn(
      consumer.templates,
      'build',
    );

    const send = vi.spyOn(
      consumer.transport,
      'send',
    ).mockResolvedValueOnce(undefined);

    await expect(
      consumer.delivery.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'SENT',
    });

    expect(build).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'recipient@example.test',
        text: expect.stringContaining(
          generated.token,
        ),
      }),
    );
  });

  it('handles disabled SMTP through the real registered transport', async () => {
    const generated = consumer.tokens.generate(
      'EMAIL_VERIFICATION',
    );

    vi.spyOn(
      consumer.issuance,
      'issue',
    ).mockResolvedValueOnce({
      kind: 'ISSUED',
      userId: USER_ID,
      email: 'recipient@example.test',
      token: generated.token,
      expiresAt: new Date(
        Date.now() + 60000,
      ).toISOString(),
    });

    await expect(
      consumer.delivery.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'DELIVERY_FAILED',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid identities without database or SMTP access', async () => {
    const send = vi.spyOn(
      consumer.transport,
      'send',
    );

    await expect(
      consumer.delivery.deliver('invalid-user-id'),
    ).rejects.toMatchObject({
      status: 503,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not access the database during module compilation', () => {
    expect(prisma.$connect).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

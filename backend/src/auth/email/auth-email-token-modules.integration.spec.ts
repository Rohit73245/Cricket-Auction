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

import type {
  AuthConfig,
} from '../../config/auth.config.js';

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

const CONFIG = {
  environment: 'production',
  frontendOrigin: 'https://auction.example.test',
  emailVerificationTtlSeconds: 86400,
  passwordResetTtlSeconds: 900,
  smtp: null,
} as AuthConfig;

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

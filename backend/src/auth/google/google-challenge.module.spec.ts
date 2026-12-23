import {
  GoogleChallengeAcknowledgementService,
} from './google-challenge-acknowledgement.service.js';

import 'reflect-metadata';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import type { Response } from 'express';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeModule,
} from './google-challenge.module.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  GoogleChallengeIssuanceService,
} from './google-challenge-issuance.service.js';

import {
  GoogleChallengeConsumptionService,
} from './google-challenge-consumption.service.js';

import {
  GoogleChallengePreflightService,
} from './google-challenge-preflight.service.js';

import {
  GOOGLE_BINDING_COOKIE_NAME,
  GOOGLE_BINDING_COOKIE_PATH,
  GoogleChallengeCookieService,
} from './google-challenge-cookie.service.js';

const config = {
  environment: 'production',
  cookie: {
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
  },
} as AuthConfig;

function mockPrisma() {
  const authGoogleChallenge = {
    create: vi.fn().mockResolvedValue({
      id: '12345678-1234-4234-8234-123456789abc',
    }),
  };

  const tx = {
    authGoogleChallenge,
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation(async () => [
      { epochMs: BigInt(Date.now()) },
    ]),
  };

  return {
    authGoogleChallenge,
    $transaction: vi.fn().mockImplementation(
      async (callback) => callback(tx),
    ),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    onModuleInit: vi.fn(),
  };
}


describe('GoogleChallengeModule', () => {
  let testing: TestingModule;
  let prisma: ReturnType<typeof mockPrisma>;

  beforeEach(async () => {
    prisma = mockPrisma();

    testing = await Test.createTestingModule({
      imports: [GoogleChallengeModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();
  });

  afterEach(async () => {
    if (testing) {
      await testing.close();
    }

    vi.restoreAllMocks();
  });

  it('imports only required infrastructure modules', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        GoogleChallengeModule,
      ),
    ).toEqual([
      PrismaModule,
      AuthConfigModule,
    ]);
  });

  it('exports only the five public challenge services', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoogleChallengeModule,
      ),
    ).toEqual([
      GoogleChallengeAcknowledgementService,
      GoogleChallengeIssuanceService,
      GoogleChallengeConsumptionService,
      GoogleChallengePreflightService,
      GoogleChallengeCookieService,
    ]);
  });

  it('does not export the secret generation service', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoogleChallengeModule,
      ),
    ).not.toContain(GoogleChallengeSecretService);
  });

  it('does not register HTTP controllers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        GoogleChallengeModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('registers exactly six providers', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      GoogleChallengeModule,
    );

    expect(
      providers.map(
        (provider: any) => provider.provide ?? provider,
      ),
    ).toEqual([
      GoogleChallengeAcknowledgementService,
      GoogleChallengeSecretService,
      GoogleChallengeIssuanceService,
      GoogleChallengeConsumptionService,
      GoogleChallengePreflightService,
      GoogleChallengeCookieService,
    ]);
  });

  it('resolves the internal secret service', () => {
    expect(
      testing.get(GoogleChallengeSecretService),
    ).toBeInstanceOf(GoogleChallengeSecretService);
  });

  it('resolves the issuance service', () => {
    expect(
      testing.get(GoogleChallengeIssuanceService),
    ).toBeInstanceOf(GoogleChallengeIssuanceService);
  });

  it('resolves the consumption service', () => {
    expect(
      testing.get(GoogleChallengeConsumptionService),
    ).toBeInstanceOf(GoogleChallengeConsumptionService);
  });

  it('resolves the preflight service', () => {
    expect(
      testing.get(GoogleChallengePreflightService),
    ).toBeInstanceOf(GoogleChallengePreflightService);
  });

  it('injects the required preflight dependencies', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      GoogleChallengeModule,
    );

    const provider = providers.find(
      (item: any) =>
        item.provide === GoogleChallengePreflightService,
    );

    expect(provider.inject).toEqual([
      PrismaService,
      GoogleChallengeSecretService,
    ]);

    expect(typeof provider.useFactory).toBe('function');
  });

  it('validates through injected transaction dependencies', async () => {
    const secrets = testing.get(
      GoogleChallengeSecretService,
    );

    const generated = secrets.generate();

    const tx = {
      authGoogleChallenge: prisma.authGoogleChallenge,
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn((..._args: unknown[]) => Promise.resolve([
        { valid: true },
      ])),
    };

    prisma.$transaction.mockImplementation(
      async (callback) => callback(tx),
    );

    const result = await testing
      .get(GoogleChallengePreflightService)
      .validate(
        generated.nonce,
        generated.browserBinding,
      );

    expect(result).toEqual({ valid: true });
    expect(Object.isFrozen(result)).toBe(true);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 10000,
      },
    );

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

    const [strings, ...parameters] =
      tx.$queryRaw.mock.calls[0];

    expect(parameters).toEqual([
      generated.nonceHash,
      generated.browserBindingHash,
    ]);

    const sql = Array.from(
      strings as unknown as TemplateStringsArray,
    ).join('?');

    expect(sql).toContain('SELECT EXISTS');
    expect(sql).not.toContain('FOR UPDATE');
    expect(sql).not.toContain(generated.nonce);
    expect(sql).not.toContain(generated.browserBinding);

    expect(
      prisma.authGoogleChallenge.create,
    ).not.toHaveBeenCalled();
  });

  it('rejects invalid challenges through injected dependencies', async () => {
    const generated = testing
      .get(GoogleChallengeSecretService)
      .generate();

    const tx = {
      authGoogleChallenge: prisma.authGoogleChallenge,
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([
        { valid: false },
      ]),
    };

    prisma.$transaction.mockImplementation(
      async (callback) => callback(tx),
    );

    await expect(
      testing.get(GoogleChallengePreflightService).validate(
        generated.nonce,
        generated.browserBinding,
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid or expired Google authentication challenge.',
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

    expect(
      prisma.authGoogleChallenge.create,
    ).not.toHaveBeenCalled();
  });

  it('sanitizes preflight transaction failures', async () => {
    const generated = testing
      .get(GoogleChallengeSecretService)
      .generate();

    prisma.$transaction.mockRejectedValueOnce(
      new Error('Private synthetic database error'),
    );

    await expect(
      testing.get(GoogleChallengePreflightService).validate(
        generated.nonce,
        generated.browserBinding,
      ),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Google authentication is temporarily unavailable.',
    });
  });

  it('rejects malformed preflight input without database access', async () => {
    await expect(
      testing.get(GoogleChallengePreflightService).validate(
        'invalid-nonce',
        'invalid-binding',
      ),
    ).rejects.toMatchObject({
      status: 401,
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();

    expect(
      prisma.authGoogleChallenge.create,
    ).not.toHaveBeenCalled();
  });

  it('resolves the cookie service', () => {
    expect(
      testing.get(GoogleChallengeCookieService),
    ).toBeInstanceOf(GoogleChallengeCookieService);
  });

  it('uses singleton service instances', () => {
    for (const token of [
      GoogleChallengeSecretService,
      GoogleChallengeIssuanceService,
      GoogleChallengeConsumptionService,
      GoogleChallengePreflightService,
      GoogleChallengeCookieService,
    ]) {
      expect(testing.get(token)).toBe(testing.get(token));
    }
  });

  it('does not perform database operations during compilation', () => {
    expect(prisma.$connect).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(
      prisma.authGoogleChallenge.create,
    ).not.toHaveBeenCalled();
    expect(prisma.onModuleInit).not.toHaveBeenCalled();
  });

  it('issues a challenge through injected dependencies', async () => {
    const issued = await testing
      .get(GoogleChallengeIssuanceService)
      .issue();

    const secrets = testing.get(
      GoogleChallengeSecretService,
    );

    expect(issued.nonce).toHaveLength(43);
    expect(issued.browserBinding).toHaveLength(43);
    expect(issued.nonce).not.toBe(issued.browserBinding);

    expect(
      prisma.authGoogleChallenge.create,
    ).toHaveBeenCalledExactlyOnceWith({
      data: {
        nonceHash: secrets.hashNonce(issued.nonce),
        browserBindingHash:
          secrets.hashBrowserBinding(issued.browserBinding),
        createdAt: expect.any(Date),
        expiresAt: new Date(issued.expiresAt),
      },
      select: {
        id: true,
      },
    });
  });

  it('consumes through injected transaction dependencies', async () => {
    const tx = {
      $executeRaw: vi.fn()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(1),
      $queryRaw: vi.fn().mockResolvedValue([
        {
          id: '12345678-1234-4234-8234-123456789abc',
        },
      ]),
    };

    prisma.$transaction.mockImplementation(
      async (callback) => callback(tx),
    );

    const generated = testing
      .get(GoogleChallengeSecretService)
      .generate();

    const result = await testing
      .get(GoogleChallengeConsumptionService)
      .consume(
        generated.nonce,
        generated.browserBinding,
      );

    expect(result).toEqual({ consumed: true });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('uses injected secure cookie configuration', async () => {
    const issued = await testing
      .get(GoogleChallengeIssuanceService)
      .issue();

    const cookie = vi.fn();

    testing.get(GoogleChallengeCookieService).set(
      { cookie } as unknown as Response,
      issued.browserBinding,
      issued.timing,
    );

    expect(cookie).toHaveBeenCalledExactlyOnceWith(
      GOOGLE_BINDING_COOKIE_NAME,
      issued.browserBinding,
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: GOOGLE_BINDING_COOKIE_PATH,
        maxAge: expect.any(Number),
      },
    );

    const maxAge = cookie.mock.calls[0][2].maxAge;

    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(300000);
  });
});

const CONSUMER = Symbol('CHALLENGE_CONSUMER');

@Module({
  imports: [GoogleChallengeModule],
  providers: [
    {
      provide: CONSUMER,
      inject: [
        GoogleChallengeIssuanceService,
        GoogleChallengeConsumptionService,
        GoogleChallengePreflightService,
        GoogleChallengeCookieService,
      ],
      useFactory: (
        issuance: GoogleChallengeIssuanceService,
        consumption: GoogleChallengeConsumptionService,
        preflight: GoogleChallengePreflightService,
        cookies: GoogleChallengeCookieService,
      ) => ({
        issuance,
        consumption,
        preflight,
        cookies,
      }),
    },
  ],
})
class ChallengeConsumerModule {}

describe('GoogleChallengeModule export boundary', () => {
  it('allows another module to inject public services', async () => {
    const testing = await Test.createTestingModule({
      imports: [ChallengeConsumerModule],
    })
      .overrideProvider(PrismaService)
      .useValue(mockPrisma())
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .compile();

    try {
      const consumer = testing.get(CONSUMER);

      expect(consumer.issuance).toBeInstanceOf(
        GoogleChallengeIssuanceService,
      );

      expect(consumer.consumption).toBeInstanceOf(
        GoogleChallengeConsumptionService,
      );

      expect(consumer.preflight).toBeInstanceOf(
        GoogleChallengePreflightService,
      );

      expect(consumer.cookies).toBeInstanceOf(
        GoogleChallengeCookieService,
      );
    } finally {
      await testing.close();
    }
  });

  it('does not expose private secret generation to consumers', async () => {
    @Module({
      imports: [GoogleChallengeModule],
      providers: [
        {
          provide: CONSUMER,
          inject: [GoogleChallengeSecretService],
          useFactory: (
            secrets: GoogleChallengeSecretService,
          ) => secrets,
        },
      ],
    })
    class InvalidConsumerModule {}

    await expect(
      Test.createTestingModule({
        imports: [InvalidConsumerModule],
      })
        .overrideProvider(PrismaService)
        .useValue(mockPrisma())
        .overrideProvider(AUTH_CONFIG)
        .useValue(config)
        .compile(),
    ).rejects.toThrow();
  });
});

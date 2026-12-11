import 'reflect-metadata';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleEnrollmentModule,
} from './google-enrollment.module.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  GoogleEnrollmentIssuanceService,
} from './google-enrollment-issuance.service.js';

import {
  GoogleEnrollmentCompletionService,
} from './google-enrollment-completion.service.js';

import {
  GoogleEnrollmentCookieService,
} from './google-enrollment-cookie.service.js';

const EXPORTED = [
  GoogleEnrollmentIssuanceService,
  GoogleEnrollmentCompletionService,
  GoogleEnrollmentCookieService,
];

const CONSUMER = Symbol('ENROLLMENT_CONSUMER');

const PRIVATE_CONSUMER = Symbol('PRIVATE_CONSUMER');

@Module({
  imports: [GoogleEnrollmentModule],
  providers: [
    {
      provide: CONSUMER,
      inject: EXPORTED,
      useFactory: (
        issuance: GoogleEnrollmentIssuanceService,
        completion: GoogleEnrollmentCompletionService,
        cookie: GoogleEnrollmentCookieService,
      ) => Object.freeze({
        issuance,
        completion,
        cookie,
      }),
    },
  ],
  exports: [CONSUMER],
})
class EnrollmentConsumerModule {}

@Module({
  imports: [GoogleEnrollmentModule],
  providers: [
    {
      provide: PRIVATE_CONSUMER,
      inject: [GoogleEnrollmentSecretService],
      useFactory: (
        secret: GoogleEnrollmentSecretService,
      ) => secret,
    },
  ],
})
class PrivateConsumerModule {}

function metadata(key: string): unknown[] {
  return Reflect.getMetadata(
    key,
    GoogleEnrollmentModule,
  ) ?? [];
}

function fixture(
  importedModule: typeof GoogleEnrollmentModule
    | typeof EnrollmentConsumerModule
    | typeof PrivateConsumerModule =
      GoogleEnrollmentModule,
) {
  const prisma = {
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };

  const config = Object.freeze({
    environment: 'production',
    cookie: Object.freeze({
      secure: true,
    }),
  });

  const builder = Test.createTestingModule({
    imports: [importedModule],
  })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(AUTH_CONFIG)
    .useValue(config);

  return { builder, prisma, config };
}

describe('GoogleEnrollmentModule', () => {
  it('imports exactly the required infrastructure modules', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual([
      PrismaModule,
      AuthConfigModule,
    ]);
  });

  it('registers exactly four internal providers', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS);

    expect(providers).toHaveLength(4);

    expect(providers).toContain(
      GoogleEnrollmentSecretService,
    );
  });

  it('exports exactly the three public enrollment services', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual(
      EXPORTED,
    );
  });

  it('does not export the secret service', () => {
    expect(metadata(MODULE_METADATA.EXPORTS))
      .not.toContain(GoogleEnrollmentSecretService);
  });

  it('does not expose HTTP controllers', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS))
      .toEqual([]);
  });

  it('is not a global module', () => {
    expect(
      Reflect.getMetadata(
        '__module:global__',
        GoogleEnrollmentModule,
      ),
    ).not.toBe(true);
  });

  it('uses explicit issuance dependency injection', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS))
      .toContainEqual({
        provide: GoogleEnrollmentIssuanceService,
        inject: [
          PrismaService,
          GoogleEnrollmentSecretService,
        ],
        useFactory: expect.any(Function),
      });
  });

  it('uses explicit completion dependency injection', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS))
      .toContainEqual({
        provide: GoogleEnrollmentCompletionService,
        inject: [
          PrismaService,
          GoogleEnrollmentSecretService,
        ],
        useFactory: expect.any(Function),
      });
  });

  it('uses explicit cookie configuration injection', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS))
      .toContainEqual({
        provide: GoogleEnrollmentCookieService,
        inject: [AUTH_CONFIG],
        useFactory: expect.any(Function),
      });
  });

  it('resolves all four providers inside the module', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      const context = testing.select(
        GoogleEnrollmentModule,
      );

      for (const service of [
        GoogleEnrollmentSecretService,
        ...EXPORTED,
      ]) {
        expect(
          context.get(service, { strict: true }),
        ).toBeInstanceOf(service);
      }
    } finally {
      await testing.close();
    }
  });

  it('injects the same private secret service into issuance and completion', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      const context = testing.select(
        GoogleEnrollmentModule,
      );

      const secrets = context.get(
        GoogleEnrollmentSecretService,
        { strict: true },
      );

      const issuance = context.get(
        GoogleEnrollmentIssuanceService,
        { strict: true },
      );

      const completion = context.get(
        GoogleEnrollmentCompletionService,
        { strict: true },
      );

      expect(Reflect.get(issuance, 'secrets'))
        .toBe(secrets);

      expect(Reflect.get(completion, 'secrets'))
        .toBe(secrets);
    } finally {
      await testing.close();
    }
  });

  it('injects the mocked Prisma provider into both services', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      const context = testing.select(
        GoogleEnrollmentModule,
      );

      const issuance = context.get(
        GoogleEnrollmentIssuanceService,
        { strict: true },
      );

      const completion = context.get(
        GoogleEnrollmentCompletionService,
        { strict: true },
      );

      expect(Reflect.get(issuance, 'prisma'))
        .toBe(f.prisma);

      expect(Reflect.get(completion, 'prisma'))
        .toBe(f.prisma);
    } finally {
      await testing.close();
    }
  });

  it('provides the overridden authentication configuration', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      expect(testing.get(AUTH_CONFIG)).toBe(f.config);

      expect(
        testing.get(GoogleEnrollmentCookieService),
      ).toBeInstanceOf(GoogleEnrollmentCookieService);
    } finally {
      await testing.close();
    }
  });

  it('provides singleton enrollment services', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      const context = testing.select(
        GoogleEnrollmentModule,
      );

      for (const service of [
        GoogleEnrollmentSecretService,
        ...EXPORTED,
      ]) {
        expect(context.get(service, { strict: true }))
          .toBe(context.get(service, { strict: true }));
      }
    } finally {
      await testing.close();
    }
  });

  it('allows another module to inject all three exported services', async () => {
    const f = fixture(EnrollmentConsumerModule);
    const testing = await f.builder.compile();

    try {
      const consumer = testing.get<{
        issuance: GoogleEnrollmentIssuanceService;
        completion: GoogleEnrollmentCompletionService;
        cookie: GoogleEnrollmentCookieService;
      }>(CONSUMER);

      const context = testing.select(
        GoogleEnrollmentModule,
      );

      expect(consumer.issuance).toBe(
        context.get(GoogleEnrollmentIssuanceService),
      );

      expect(consumer.completion).toBe(
        context.get(GoogleEnrollmentCompletionService),
      );

      expect(consumer.cookie).toBe(
        context.get(GoogleEnrollmentCookieService),
      );
    } finally {
      await testing.close();
    }
  });

  it('prevents another module from injecting the private secret service', async () => {
    const f = fixture(PrivateConsumerModule);

    await expect(f.builder.compile())
      .rejects.toThrow(/GoogleEnrollmentSecretService/);
  });

  it('does not connect to or query the database during module lifecycle', async () => {
    const f = fixture();
    const testing = await f.builder.compile();

    try {
      await testing.init();

      expect(f.prisma.$connect).not.toHaveBeenCalled();
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
      expect(f.prisma.$queryRaw).not.toHaveBeenCalled();
      expect(f.prisma.$executeRaw).not.toHaveBeenCalled();
    } finally {
      await testing.close();
    }

    expect(f.prisma.$disconnect).not.toHaveBeenCalled();
  });
});

import 'reflect-metadata';

import { Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { SchedulerRegistry } from '@nestjs/schedule';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  AccountLoginRateLimitModule,
} from './account-login-rate-limit.module.js';

import {
  AccountLoginReservationService,
} from './account-login-reservation.service.js';

import {
  AccountLoginFailureService,
} from './account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from './account-login-release.service.js';

import {
  AccountLoginCleanupService,
} from './account-login-cleanup.service.js';

import {
  AccountLoginCleanupScheduler,
} from './account-login-cleanup.scheduler.js';

const existingProviders = [
  AccountLoginReservationService,
  AccountLoginFailureService,
  AccountLoginReleaseService,
];

@Module({
  imports: [AccountLoginRateLimitModule],
})
class RateLimitConsumerModule {}

function createPrismaMock() {
  const forbidden = () => {
    throw new Error('Unexpected database operation.');
  };

  return {
    $connect: vi.fn(forbidden),
    $disconnect: vi.fn(forbidden),
    $transaction: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    $queryRawUnsafe: vi.fn(forbidden),
    $executeRawUnsafe: vi.fn(forbidden),
    onModuleInit: vi.fn(),
    onApplicationShutdown: vi.fn(),
  };
}

describe('AccountLoginRateLimitModule cleanup metadata', () => {
  it('preserves the exact Prisma module import', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        AccountLoginRateLimitModule,
      ),
    ).toEqual([PrismaModule]);
  });

  it('registers the cleanup service and existing providers exactly once', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        AccountLoginRateLimitModule,
      ),
    ).toEqual([
      AccountLoginCleanupService,
      AccountLoginCleanupScheduler,
      ...existingProviders,
    ]);
  });

  it('preserves the exact existing module exports', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        AccountLoginRateLimitModule,
      ),
    ).toEqual(existingProviders);
  });

  it('keeps the cleanup service private', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        AccountLoginRateLimitModule,
      ),
    ).not.toContain(AccountLoginCleanupService);
  });

  it('registers the cleanup scheduler exactly once and keeps it private', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AccountLoginRateLimitModule,
    );

    expect(
      providers.filter(
        (provider: unknown) =>
          provider === AccountLoginCleanupScheduler,
      ),
    ).toHaveLength(1);

    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        AccountLoginRateLimitModule,
      ),
    ).not.toContain(AccountLoginCleanupScheduler);
  });
});

describe('AccountLoginRateLimitModule cleanup integration', () => {
  let context: TestingModule | undefined;
  let prisma: ReturnType<typeof createPrismaMock>;

  beforeEach(async () => {
    prisma = createPrismaMock();

    context = await Test.createTestingModule({
      imports: [RateLimitConsumerModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
  });

  afterEach(async () => {
    try {
      await context?.close();
    } finally {
      context = undefined;

      for (const operation of [
        prisma.$connect,
        prisma.$disconnect,
        prisma.$transaction,
        prisma.$queryRaw,
        prisma.$executeRaw,
        prisma.$queryRawUnsafe,
        prisma.$executeRawUnsafe,
      ]) {
        expect(operation).not.toHaveBeenCalled();
      }
    }
  });

  function moduleContext() {
    if (!context) {
      throw new Error('Missing test module.');
    }

    return context.select(AccountLoginRateLimitModule);
  }

  it('resolves the real cleanup service through NestJS injection', () => {
    const instance = moduleContext().get(
      AccountLoginCleanupService,
      { strict: true },
    );

    expect(instance).toBeInstanceOf(
      AccountLoginCleanupService,
    );
  });

  it('returns the same cleanup service instance on repeated resolution', () => {
    const first = moduleContext().get(
      AccountLoginCleanupService,
      { strict: true },
    );

    const second = moduleContext().get(
      AccountLoginCleanupService,
      { strict: true },
    );

    expect(first).toBe(second);
  });

  it('resolves the overridden Prisma dependency', () => {
    expect(
      context!.get(PrismaService),
    ).toBe(prisma);
  });

  it('preserves the existing reservation service', () => {
    expect(
      moduleContext().get(
        AccountLoginReservationService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginReservationService);
  });

  it('preserves the existing failure service', () => {
    expect(
      moduleContext().get(
        AccountLoginFailureService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginFailureService);
  });

  it('preserves the existing release service', () => {
    expect(
      moduleContext().get(
        AccountLoginReleaseService,
        { strict: true },
      ),
    ).toBeInstanceOf(AccountLoginReleaseService);
  });

  it('resolves the registered cleanup scheduler as a singleton', () => {
    const first = moduleContext().get(
      AccountLoginCleanupScheduler,
      { strict: true },
    );

    const second = moduleContext().get(
      AccountLoginCleanupScheduler,
      { strict: true },
    );

    expect(first).toBeInstanceOf(
      AccountLoginCleanupScheduler,
    );

    expect(first).toBe(second);
  });

  it('does not introduce a scheduler registry', () => {
    expect(() =>
      context!.get(SchedulerRegistry),
    ).toThrow();
  });

  it('initializes without executing cleanup', async () => {
    const cleanup = moduleContext().get(
      AccountLoginCleanupService,
      { strict: true },
    );

    const execute = vi.spyOn(
      cleanup,
      'cleanupExpiredAttempts',
    );

    await context!.init();

    expect(execute).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('initializes and closes without database access', async () => {
    const cleanup = moduleContext().get(
      AccountLoginCleanupService,
      { strict: true },
    );

    const execute = vi.spyOn(
      cleanup,
      'cleanupExpiredAttempts',
    );

    await context!.init();
    await context!.close();
    context = undefined;

    expect(execute).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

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

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeCleanupModule,
} from './google-challenge-cleanup.module.js';

import {
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

import {
  GoogleChallengeCleanupScheduler,
} from './google-challenge-cleanup.scheduler.js';

function mockPrisma() {
  const executeRaw = vi.fn()
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(12);

  return {
    executeRaw,
    $transaction: vi.fn(
      async (callback) => callback({
        $executeRaw: executeRaw,
      }),
    ),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    onModuleInit: vi.fn(),
  };
}

describe('GoogleChallengeCleanupModule', () => {
  let testing: TestingModule;
  let prisma: ReturnType<typeof mockPrisma>;

  beforeEach(async () => {
    prisma = mockPrisma();

    testing = await Test.createTestingModule({
      imports: [GoogleChallengeCleanupModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
  });

  afterEach(async () => {
    if (testing) {
      await testing.close();
    }

    vi.restoreAllMocks();
  });

  it('imports only Prisma infrastructure', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        GoogleChallengeCleanupModule,
      ),
    ).toEqual([PrismaModule]);
  });

  it('registers exactly two maintenance providers', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      GoogleChallengeCleanupModule,
    );

    expect(
      providers.map(
        (provider: any) => provider.provide ?? provider,
      ),
    ).toEqual([
      GoogleChallengeCleanupService,
      GoogleChallengeCleanupScheduler,
    ]);
  });

  it('does not export maintenance providers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoogleChallengeCleanupModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('does not register HTTP controllers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        GoogleChallengeCleanupModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('resolves the cleanup service', () => {
    expect(
      testing.get(GoogleChallengeCleanupService),
    ).toBeInstanceOf(GoogleChallengeCleanupService);
  });

  it('resolves the cleanup scheduler', () => {
    expect(
      testing.get(GoogleChallengeCleanupScheduler),
    ).toBeInstanceOf(GoogleChallengeCleanupScheduler);
  });

  it('uses singleton maintenance providers', () => {
    expect(
      testing.get(GoogleChallengeCleanupService),
    ).toBe(
      testing.get(GoogleChallengeCleanupService),
    );

    expect(
      testing.get(GoogleChallengeCleanupScheduler),
    ).toBe(
      testing.get(GoogleChallengeCleanupScheduler),
    );
  });

  it('does not access the database during compilation', () => {
    expect(prisma.$connect).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.executeRaw).not.toHaveBeenCalled();
    expect(prisma.onModuleInit).not.toHaveBeenCalled();
  });

  it('executes cleanup through injected Prisma', async () => {
    const service = testing.get(
      GoogleChallengeCleanupService,
    );

    expect(
      await service.cleanupExpiredChallenges(),
    ).toEqual({
      deletedChallenges: 12,
    });

    expect(prisma.$transaction)
      .toHaveBeenCalledTimes(1);

    expect(prisma.executeRaw)
      .toHaveBeenCalledTimes(2);
  });

  it('connects the scheduler to the cleanup service', async () => {
    const scheduler = testing.get(
      GoogleChallengeCleanupScheduler,
    );

    await scheduler.runCleanup();

    expect(prisma.$transaction)
      .toHaveBeenCalledTimes(1);

    expect(prisma.executeRaw)
      .toHaveBeenCalledTimes(2);
  });

  it('shares the injected cleanup service instance', async () => {
    const service = testing.get(
      GoogleChallengeCleanupService,
    );

    const spy = vi.spyOn(
      service,
      'cleanupExpiredChallenges',
    ).mockResolvedValue({
      deletedChallenges: 0,
    });

    await testing.get(
      GoogleChallengeCleanupScheduler,
    ).runCleanup();

    expect(spy).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
  });

  it('prevents overlapping injected scheduler executions', async () => {
    const scheduler = testing.get(
      GoogleChallengeCleanupScheduler,
    );

    await Promise.all([
      scheduler.runCleanup(),
      scheduler.runCleanup(),
      scheduler.runCleanup(),
    ]);

    expect(prisma.$transaction)
      .toHaveBeenCalledTimes(1);
  });

  it('stops scheduler execution when the module closes', async () => {
    const scheduler = testing.get(
      GoogleChallengeCleanupScheduler,
    );

    await testing.close();

    await scheduler.runCleanup();

    expect(prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('waits for active cleanup during module shutdown', async () => {
    const service = testing.get(
      GoogleChallengeCleanupService,
    );

    const scheduler = testing.get(
      GoogleChallengeCleanupScheduler,
    );

    let release!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    let receivedSignal: AbortSignal | undefined;

    vi.spyOn(
      service,
      'cleanupExpiredChallenges',
    ).mockImplementation(async (signal) => {
      receivedSignal = signal;

      await pending;

      return { deletedChallenges: 0 };
    });

    const operation = scheduler.runCleanup();

    await Promise.resolve();

    let closed = false;

    const closing = testing.close().then(() => {
      closed = true;
    });

    try {
      await vi.waitFor(() => {
        expect(receivedSignal?.aborted).toBe(true);
      });

      expect(closed).toBe(false);
    } finally {
      release();

      await operation;
      await closing;
    }

    expect(closed).toBe(true);
  });
});

describe('GoogleChallengeCleanupModule boundaries', () => {
  for (const token of [
    GoogleChallengeCleanupService,
    GoogleChallengeCleanupScheduler,
  ]) {
    it(`keeps \${token.name} private`, async () => {
      const consumer = Symbol('INVALID_CONSUMER');

      @Module({
        imports: [GoogleChallengeCleanupModule],
        providers: [
          {
            provide: consumer,
            inject: [token],
            useFactory: (value: unknown) => value,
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
          .compile(),
      ).rejects.toThrow();
    });
  }
});

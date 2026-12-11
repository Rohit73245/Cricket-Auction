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
  GoogleEnrollmentCleanupModule,
} from './google-enrollment-cleanup.module.js';

import {
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

import {
  GoogleEnrollmentCleanupScheduler,
} from './google-enrollment-cleanup.scheduler.js';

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

describe('GoogleEnrollmentCleanupModule', () => {
  let testing: TestingModule;
  let prisma: ReturnType<typeof mockPrisma>;

  beforeEach(async () => {
    prisma = mockPrisma();

    testing = await Test.createTestingModule({
      imports: [GoogleEnrollmentCleanupModule],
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
        GoogleEnrollmentCleanupModule,
      ),
    ).toEqual([PrismaModule]);
  });

  it('registers exactly two maintenance providers', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      GoogleEnrollmentCleanupModule,
    );

    expect(
      providers.map(
        (provider: any) => provider.provide ?? provider,
      ),
    ).toEqual([
      GoogleEnrollmentCleanupService,
      GoogleEnrollmentCleanupScheduler,
    ]);
  });

  it('does not export maintenance providers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoogleEnrollmentCleanupModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('does not register HTTP controllers', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        GoogleEnrollmentCleanupModule,
      ) ?? [],
    ).toEqual([]);
  });

  it('resolves the cleanup service', () => {
    expect(
      testing.get(GoogleEnrollmentCleanupService),
    ).toBeInstanceOf(GoogleEnrollmentCleanupService);
  });

  it('resolves the cleanup scheduler', () => {
    expect(
      testing.get(GoogleEnrollmentCleanupScheduler),
    ).toBeInstanceOf(GoogleEnrollmentCleanupScheduler);
  });

  it('uses singleton maintenance providers', () => {
    expect(
      testing.get(GoogleEnrollmentCleanupService),
    ).toBe(
      testing.get(GoogleEnrollmentCleanupService),
    );

    expect(
      testing.get(GoogleEnrollmentCleanupScheduler),
    ).toBe(
      testing.get(GoogleEnrollmentCleanupScheduler),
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
      GoogleEnrollmentCleanupService,
    );

    expect(
      await service.cleanupExpiredEnrollments(),
    ).toEqual({
      deletedEnrollments: 12,
    });

    expect(prisma.$transaction)
      .toHaveBeenCalledTimes(1);

    expect(prisma.executeRaw)
      .toHaveBeenCalledTimes(2);
  });

  it('connects the scheduler to the cleanup service', async () => {
    const scheduler = testing.get(
      GoogleEnrollmentCleanupScheduler,
    );

    await scheduler.runCleanup();

    expect(prisma.$transaction)
      .toHaveBeenCalledTimes(1);

    expect(prisma.executeRaw)
      .toHaveBeenCalledTimes(2);
  });

  it('shares the injected cleanup service instance', async () => {
    const service = testing.get(
      GoogleEnrollmentCleanupService,
    );

    const spy = vi.spyOn(
      service,
      'cleanupExpiredEnrollments',
    ).mockResolvedValue({
      deletedEnrollments: 0,
    });

    await testing.get(
      GoogleEnrollmentCleanupScheduler,
    ).runCleanup();

    expect(spy).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
  });

  it('prevents overlapping injected scheduler executions', async () => {
    const scheduler = testing.get(
      GoogleEnrollmentCleanupScheduler,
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
      GoogleEnrollmentCleanupScheduler,
    );

    await testing.close();

    await scheduler.runCleanup();

    expect(prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('waits for active cleanup during module shutdown', async () => {
    const service = testing.get(
      GoogleEnrollmentCleanupService,
    );

    const scheduler = testing.get(
      GoogleEnrollmentCleanupScheduler,
    );

    let release!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    let receivedSignal: AbortSignal | undefined;

    vi.spyOn(
      service,
      'cleanupExpiredEnrollments',
    ).mockImplementation(async (signal) => {
      receivedSignal = signal;

      await pending;

      return { deletedEnrollments: 0 };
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

describe('GoogleEnrollmentCleanupModule boundaries', () => {
  for (const token of [
    GoogleEnrollmentCleanupService,
    GoogleEnrollmentCleanupScheduler,
  ]) {
    it(`keeps \${token.name} private`, async () => {
      const consumer = Symbol('INVALID_CONSUMER');

      @Module({
        imports: [GoogleEnrollmentCleanupModule],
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

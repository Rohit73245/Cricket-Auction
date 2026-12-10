import 'reflect-metadata';

import { Inject, Injectable, Module } from '@nestjs/common';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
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
  AccountLoginCleanupScheduler,
  ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
} from './account-login-cleanup.scheduler.js';

import {
  AccountLoginCleanupService,
  type AccountLoginCleanupResult,
} from './account-login-cleanup.service.js';

import {
  ACCOUNT_LOGIN_RATE_LIMIT,
} from './account-login-rate-limit.policy.js';

const interval = ACCOUNT_LOGIN_RATE_LIMIT.cleanupIntervalMs;

const result: AccountLoginCleanupResult = Object.freeze({
  discoveredCandidates: 0,
  processedAccounts: 0,
  skippedAccounts: 0,
  failedAccounts: 0,
  deletedAttempts: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

// Test-only modules reproduce shared Prisma dependencies
// without importing or starting the production application.

@Injectable()
class SharedDatabaseConsumer {
  constructor(
    @Inject(PrismaService)
    readonly prisma: PrismaService,
  ) {}
}

@Module({
  imports: [PrismaModule],
  providers: [SharedDatabaseConsumer],
  exports: [SharedDatabaseConsumer],
})
class SharedDatabaseConsumerModule {}

@Module({
  imports: [PrismaModule],
  providers: [
    AccountLoginCleanupService,
    AccountLoginCleanupScheduler,
  ],
})
class CleanupFeatureTestModule {}

@Module({
  imports: [CleanupFeatureTestModule],
})
class NestedAuthenticationTestModule {}

function createCleanupMock() {
  return vi.fn(
    async (
      _signal?: AbortSignal,
    ): Promise<AccountLoginCleanupResult> => result,
  );
}

function createPrismaMock(
  events: string[],
  beforeDisconnect: () => void,
) {
  const forbidden = () => {
    throw new Error('Unexpected real database operation.');
  };

  const disconnect = vi.fn(async () => {
    beforeDisconnect();
    events.push('prisma-disconnect');
  });

  return {
    $connect: vi.fn(forbidden),
    $disconnect: disconnect,
    $transaction: vi.fn(forbidden),
    $queryRaw: vi.fn(forbidden),
    $executeRaw: vi.fn(forbidden),
    $queryRawUnsafe: vi.fn(forbidden),
    $executeRawUnsafe: vi.fn(forbidden),

    onModuleInit: vi.fn(async () => {
      events.push('prisma-init');
    }),

    onApplicationShutdown: vi.fn(async () => {
      await Reflect.apply(
        PrismaService.prototype.onApplicationShutdown,
        { $disconnect: disconnect },
        [],
      );
    }),
  };
}

describe('Cleanup lifecycle with shared Prisma dependencies', () => {
  let context: TestingModule | undefined;
  let closing: Promise<void> | undefined;
  let registry: SchedulerRegistry;
  let scheduler: AccountLoginCleanupScheduler;
  let events: string[];
  let intervalsAtDisconnect: string[][];

  let cleanup: ReturnType<typeof createCleanupMock>;
  let prisma: ReturnType<typeof createPrismaMock>;

  let pending:
    | ReturnType<typeof deferred<AccountLoginCleanupResult>>
    | undefined;

  function closeContext(): Promise<void> {
    closing ??= context!.close();
    return closing;
  }

  async function beginActiveCleanup() {
    const operation = deferred<AccountLoginCleanupResult>();
    pending = operation;

    cleanup.mockImplementationOnce(async (signal) => {
      events.push('cleanup-start');

      const onAbort = () => {
        events.push('cleanup-cancelled');
      };

      signal?.addEventListener('abort', onAbort, {
        once: true,
      });

      try {
        return await operation.promise;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        events.push('cleanup-finish');
      }
    });

    await context!.init();
    await vi.advanceTimersByTimeAsync(interval);

    expect(cleanup).toHaveBeenCalledTimes(1);

    const signal = cleanup.mock.calls[0]?.[0];

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    return { operation, signal };
  }

  async function beginObservedShutdown() {
    const started = deferred<void>();

    const original =
      scheduler.onModuleDestroy.bind(scheduler);

    vi.spyOn(scheduler, 'onModuleDestroy')
      .mockImplementation(() => {
        const operation = original();
        started.resolve(undefined);
        return operation;
      });

    const completion = closeContext();

    // Bound observation if framework ordering regresses.
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        started.promise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error('Scheduler shutdown not observed.'));
          }, 2000);
        }),
      ]);
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }

    return { completion };
  }

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    });

    events = [];
    intervalsAtDisconnect = [];
    closing = undefined;
    pending = undefined;

    cleanup = createCleanupMock();

    prisma = createPrismaMock(events, () => {
      intervalsAtDisconnect.push(registry.getIntervals());
    });

    context = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ScheduleModule.forRoot(),
        SharedDatabaseConsumerModule,
        NestedAuthenticationTestModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AccountLoginCleanupService)
      .useValue({
        cleanupExpiredAttempts: cleanup,
      })
      .compile();

    registry = context.get(SchedulerRegistry);

    scheduler = context
      .select(CleanupFeatureTestModule)
      .get(AccountLoginCleanupScheduler, { strict: true });
  });

  afterEach(async () => {
    try {
      pending?.resolve(result);

      if (context) {
        await closeContext();
      }

      for (const operation of [
        prisma.$connect,
        prisma.$transaction,
        prisma.$queryRaw,
        prisma.$executeRaw,
        prisma.$queryRawUnsafe,
        prisma.$executeRawUnsafe,
      ]) {
        expect(operation).not.toHaveBeenCalled();
      }
    } finally {
      context = undefined;
      closing = undefined;
      pending = undefined;

      vi.clearAllTimers();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('shares one Prisma instance across root and sibling modules', async () => {
    const consumer = context!.get(SharedDatabaseConsumer);

    expect(consumer.prisma).toBe(prisma);
    expect(context!.get(PrismaService)).toBe(prisma);

    expect(
      context!.select(PrismaModule)
        .get(PrismaService, { strict: true }),
    ).toBe(prisma);

    await context!.init();

    expect(prisma.onModuleInit).toHaveBeenCalledTimes(1);
    expect(registry.getIntervals()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ]);

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('cancels nested cleanup before disconnecting shared Prisma', async () => {
    const { operation, signal } = await beginActiveCleanup();

    const shutdown = await beginObservedShutdown();

    try {
      expect(signal?.aborted).toBe(true);
      expect(events).toContain('cleanup-cancelled');
      expect(events).not.toContain('cleanup-finish');
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      operation.resolve(result);
      await shutdown.completion;
    }

    expect(events).toEqual([
      'prisma-init',
      'cleanup-start',
      'cleanup-cancelled',
      'cleanup-finish',
      'prisma-disconnect',
    ]);

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('removes scheduled intervals before the actual Prisma shutdown hook', async () => {
    await context!.init();

    expect(registry.getIntervals()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ]);

    await closeContext();

    expect(intervalsAtDisconnect).toEqual([[]]);
    expect(registry.getIntervals()).toEqual([]);
    expect(prisma.onApplicationShutdown)
      .toHaveBeenCalledTimes(1);
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps shared Prisma available while cancelled cleanup settles', async () => {
    const { operation } = await beginActiveCleanup();

    const shutdown = await beginObservedShutdown();

    let completed = false;

    const completion = shutdown.completion.then(() => {
      completed = true;
    });

    try {
      await vi.advanceTimersByTimeAsync(interval * 2);

      expect(completed).toBe(false);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(prisma.$disconnect).not.toHaveBeenCalled();

      await scheduler.runCleanup();

      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      operation.resolve(result);
      await completion;
    }

    expect(completed).toBe(true);
    expect(intervalsAtDisconnect).toEqual([[]]);
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('prevents future cleanup after shared Prisma disconnects', async () => {
    await context!.init();

    await closeContext();

    await vi.advanceTimersByTimeAsync(interval * 3);
    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
    expect(registry.getIntervals()).toEqual([]);
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });
});

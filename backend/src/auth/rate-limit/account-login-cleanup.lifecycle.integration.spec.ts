import 'reflect-metadata';

import { Logger, Module } from '@nestjs/common';
import {
  ScheduleModule,
  SchedulerRegistry,
} from '@nestjs/schedule';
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

// Test-only module. Never imported into the production graph.
@Module({
  imports: [PrismaModule],
  providers: [
    AccountLoginCleanupService,
    AccountLoginCleanupScheduler,
  ],
})
class CleanupLifecycleTestModule {}

const interval = ACCOUNT_LOGIN_RATE_LIMIT.cleanupIntervalMs;

const successfulResult: AccountLoginCleanupResult =
  Object.freeze({
    discoveredCandidates: 0,
    processedAccounts: 0,
    skippedAccounts: 0,
    failedAccounts: 0,
    deletedAttempts: 0,
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function createPrismaMock(events: string[]) {
  const forbidden = () => {
    throw new Error('Unexpected real database operation.');
  };

  const disconnect = vi.fn(async () => {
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

describe('Account login cleanup NestJS lifecycle', () => {
  let context: TestingModule | undefined;
  let closing: Promise<void> | undefined;
  let scheduler: AccountLoginCleanupScheduler;
  let registry: SchedulerRegistry;
  let events: string[];
  let prisma: ReturnType<typeof createPrismaMock>;

  let cleanup: ReturnType<typeof createCleanupMock>;

  let pending:
    | ReturnType<typeof deferred<AccountLoginCleanupResult>>
    | undefined;

  function createCleanupMock() {
    return vi.fn(
      async (
        _signal?: AbortSignal,
      ): Promise<AccountLoginCleanupResult> =>
        successfulResult,
    );
  }

  function beginClose(): Promise<void> {
    if (!closing) {
      closing = context!.close();
    }

    return closing;
  }

  function holdCleanup() {
    pending = deferred<AccountLoginCleanupResult>();

    const operation = pending;

    cleanup.mockImplementationOnce(async () => {
      events.push('cleanup-start');

      try {
        return await operation.promise;
      } finally {
        events.push('cleanup-finish');
      }
    });

    return operation;
  }

  async function beginActiveCleanup() {
    const operation = holdCleanup();

    await context!.init();
    await vi.advanceTimersByTimeAsync(interval);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(events).toContain('cleanup-start');
    expect(events).not.toContain('cleanup-finish');

    return operation;
  }

  async function beginObservedShutdown() {
    const started = deferred<void>();

    const original = scheduler.onModuleDestroy.bind(scheduler);

    vi.spyOn(scheduler, 'onModuleDestroy')
      .mockImplementation(() => {
        const operation = original();
        events.push('scheduler-shutdown');
        started.resolve(undefined);
        return operation;
      });

    const operation = beginClose();

    // Allow the actual Nest lifecycle to reach the scheduler.
    await started.promise;

    return { operation };
  }

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    });

    events = [];
    closing = undefined;
    pending = undefined;

    prisma = createPrismaMock(events);
    cleanup = createCleanupMock();

    context = await Test.createTestingModule({
      imports: [
        ScheduleModule.forRoot(),
        CleanupLifecycleTestModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AccountLoginCleanupService)
      .useValue({
        cleanupExpiredAttempts: cleanup,
      })
      .compile();

    scheduler = context
      .select(CleanupLifecycleTestModule)
      .get(AccountLoginCleanupScheduler, { strict: true });

    registry = context.get(SchedulerRegistry);
  });

  afterEach(async () => {
    try {
      // Release synthetic pending work even when assertions fail.
      pending?.resolve(successfulResult);

      if (context) {
        await beginClose();
      }

      expect(prisma.$connect).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
      expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    } finally {
      context = undefined;
      closing = undefined;
      pending = undefined;

      vi.clearAllTimers();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('does not schedule or execute cleanup before initialization', async () => {
    expect(registry.getIntervals()).toEqual([]);

    await vi.advanceTimersByTimeAsync(interval * 2);

    expect(cleanup).not.toHaveBeenCalled();
    expect(prisma.onModuleInit).not.toHaveBeenCalled();
  });

  it('registers exactly one interval without immediate cleanup', async () => {
    await context!.init();

    expect(scheduler).toBeInstanceOf(
      AccountLoginCleanupScheduler,
    );

    expect(registry.getIntervals()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ]);

    expect(cleanup).not.toHaveBeenCalled();
    expect(prisma.onModuleInit).toHaveBeenCalledTimes(1);
  });

  it('executes the first cleanup after exactly five minutes', async () => {
    expect(interval).toBe(300_000);

    await context!.init();

    await vi.advanceTimersByTimeAsync(interval - 1);

    expect(cleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('executes subsequent scheduled cleanup operations', async () => {
    await context!.init();

    await vi.advanceTimersByTimeAsync(interval);
    expect(cleanup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(interval);
    expect(cleanup).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(interval);
    expect(cleanup).toHaveBeenCalledTimes(3);
  });

  it('prevents overlapping scheduled cleanup operations', async () => {
    const operation = await beginActiveCleanup();

    await vi.advanceTimersByTimeAsync(interval * 2);

    expect(cleanup).toHaveBeenCalledTimes(1);

    operation.resolve(successfulResult);

    await vi.advanceTimersByTimeAsync(0);

    expect(events).toContain('cleanup-finish');

    await vi.advanceTimersByTimeAsync(interval);

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('shuts down safely without active cleanup', async () => {
    await context!.init();

    await beginClose();

    expect(cleanup).not.toHaveBeenCalled();
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);

    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('drains active cleanup before Prisma disconnects', async () => {
    const operation = await beginActiveCleanup();

    const shutdown = await beginObservedShutdown();

    try {
      expect(events).toContain('scheduler-shutdown');
      expect(events).not.toContain('cleanup-finish');
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      operation.resolve(successfulResult);
      await shutdown.operation;
    }

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);

    expect(events).toEqual([
      'prisma-init',
      'cleanup-start',
      'scheduler-shutdown',
      'cleanup-finish',
      'prisma-disconnect',
    ]);
  });

  it('blocks interval triggers while shutdown drains active cleanup', async () => {
    const operation = await beginActiveCleanup();

    const shutdown = await beginObservedShutdown();

    try {
      await vi.advanceTimersByTimeAsync(interval * 2);

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      operation.resolve(successfulResult);
      await shutdown.operation;
    }

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('finishes shutdown safely when active cleanup rejects', async () => {
    const error = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const operation = await beginActiveCleanup();

    const shutdown = await beginObservedShutdown();

    try {
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      operation.reject(
        new Error('synthetic private database error'),
      );

      await shutdown.operation;
    }

    expect(error).toHaveBeenCalledTimes(1);

    expect(error).toHaveBeenCalledWith(
      'Account login cleanup execution failed.',
    );

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);

    expect(events.indexOf('cleanup-finish'))
      .toBeLessThan(events.indexOf('prisma-disconnect'));
  });

  it('removes the interval and prevents future cleanup after shutdown', async () => {
    await context!.init();

    expect(registry.getIntervals()).toEqual([
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ]);

    await beginClose();

    expect(registry.getIntervals()).toEqual([]);

    await vi.advanceTimersByTimeAsync(interval * 3);
    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('delivers a non-aborted signal through the actual NestJS interval', async () => {
    await context!.init();

    await vi.advanceTimersByTimeAsync(interval);

    expect(cleanup).toHaveBeenCalledTimes(1);

    const signal = cleanup.mock.calls[0]?.[0];

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    expect(prisma.$disconnect).not.toHaveBeenCalled();
  });

  it('aborts the active cleanup signal through actual NestJS shutdown', async () => {
    const operation = await beginActiveCleanup();

    const signal = cleanup.mock.calls[0]?.[0];
    const onAbort = vi.fn();

    try {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);

      signal?.addEventListener('abort', onAbort);

      const shutdown = await beginObservedShutdown();

      expect(signal?.aborted).toBe(true);
      expect(onAbort).toHaveBeenCalledTimes(1);

      expect(prisma.$disconnect).not.toHaveBeenCalled();

      operation.resolve(successfulResult);

      await shutdown.operation;

      expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
      expect(onAbort).toHaveBeenCalledTimes(1);
    } finally {
      operation.resolve(successfulResult);

      signal?.removeEventListener('abort', onAbort);

      await beginClose();
    }
  });

  it('waits for cleanup settlement after cancellation before disconnecting Prisma', async () => {
    const operation = await beginActiveCleanup();

    const signal = cleanup.mock.calls[0]?.[0];

    const shutdown = await beginObservedShutdown();

    let closed = false;

    const completion = shutdown.operation.then(() => {
      closed = true;
    });

    try {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(true);

      await vi.advanceTimersByTimeAsync(interval * 2);

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(closed).toBe(false);

      expect(events).not.toContain('cleanup-finish');
      expect(prisma.$disconnect).not.toHaveBeenCalled();
    } finally {
      operation.resolve(successfulResult);

      await completion;
    }

    expect(closed).toBe(true);

    expect(events).toEqual([
      'prisma-init',
      'cleanup-start',
      'scheduler-shutdown',
      'cleanup-finish',
      'prisma-disconnect',
    ]);

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('allows cancellation-aware cleanup to finish before Prisma disconnects', async () => {
    const operation = deferred<AccountLoginCleanupResult>();

    pending = operation;

    let observedSignal: AbortSignal | undefined;

    cleanup.mockImplementationOnce(async (signal) => {
      observedSignal = signal;

      events.push('cleanup-start');

      const onAbort = () => {
        events.push('cleanup-cancelled');

        operation.resolve(successfulResult);
      };

      signal?.addEventListener('abort', onAbort, {
        once: true,
      });

      if (signal?.aborted) {
        onAbort();
      }

      try {
        return await operation.promise;
      } finally {
        signal?.removeEventListener('abort', onAbort);

        events.push('cleanup-finish');
      }
    });

    await context!.init();

    await vi.advanceTimersByTimeAsync(interval);

    try {
      expect(cleanup).toHaveBeenCalledTimes(1);

      expect(observedSignal).toBeInstanceOf(AbortSignal);
      expect(observedSignal?.aborted).toBe(false);

      const shutdown = await beginObservedShutdown();

      expect(observedSignal?.aborted).toBe(true);

      await shutdown.operation;

      expect(events).toEqual([
        'prisma-init',
        'cleanup-start',
        'cleanup-cancelled',
        'scheduler-shutdown',
        'cleanup-finish',
        'prisma-disconnect',
      ]);

      expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
    } finally {
      operation.resolve(successfulResult);

      await beginClose();
    }
  });

  it('prevents further interval and manual cleanup after cancellation and shutdown', async () => {
    const operation = await beginActiveCleanup();

    const signal = cleanup.mock.calls[0]?.[0];

    const shutdown = await beginObservedShutdown();

    try {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(true);

      await scheduler.runCleanup();

      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      operation.resolve(successfulResult);

      await shutdown.operation;
    }

    expect(registry.getIntervals()).toEqual([]);

    await vi.advanceTimersByTimeAsync(interval * 3);

    await scheduler.runCleanup();
    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);

    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

});

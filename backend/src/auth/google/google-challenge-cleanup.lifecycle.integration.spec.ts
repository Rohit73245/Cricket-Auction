import 'reflect-metadata';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Logger } from '@nestjs/common';

import {
  ScheduleModule,
  SchedulerRegistry,
} from '@nestjs/schedule';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeCleanupModule,
} from './google-challenge-cleanup.module.js';

import {
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

import {
  GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME,
  GoogleChallengeCleanupScheduler,
} from './google-challenge-cleanup.scheduler.js';

const INTERVAL = 300000;
const NAME = GOOGLE_CHALLENGE_CLEANUP_INTERVAL_NAME;

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('Google challenge scheduler lifecycle integration', () => {
  let context: TestingModule | undefined;
  let registry: SchedulerRegistry;

  let cleanup: ReturnType<
    typeof vi.fn<
      GoogleChallengeCleanupService['cleanupExpiredChallenges']
    >
  >;
  let transaction: ReturnType<typeof vi.fn>;
  let executeRaw: ReturnType<typeof vi.fn>;
  let disconnect: ReturnType<typeof vi.fn>;

  let closing: Promise<void> | undefined;

  let releases: Array<() => void>;

  async function initialize(
    enabled = true,
    mockCleanup = true,
  ) {
    const prisma = {
      onModuleInit: vi.fn(),
      onApplicationShutdown: disconnect,
      $transaction: transaction,
      $connect: vi.fn(),
      $disconnect: vi.fn(),
    };

    context = await Test.createTestingModule({
      imports: [
        ScheduleModule.forRoot(),
        ...(enabled ? [GoogleChallengeCleanupModule] : []),
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    if (enabled && mockCleanup) {
      vi.spyOn(
        context.get(GoogleChallengeCleanupService),
        'cleanupExpiredChallenges',
      ).mockImplementation(cleanup);
    }

    await context.init();

    registry = context.get(SchedulerRegistry);
  }

  function closeContext(): Promise<void> {
    if (!closing) {
      closing = context!.close();
    }

    return closing;
  }

  function pendingCleanup() {
    const pending = deferred();

    releases.push(pending.resolve);

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedChallenges: 0 };
    });

    return pending;
  }

  beforeEach(() => {
    context = undefined;
    closing = undefined;
    releases = [];

    vi.useFakeTimers();

    cleanup = vi.fn<
      GoogleChallengeCleanupService['cleanupExpiredChallenges']
    >().mockResolvedValue({
      deletedChallenges: 0,
    });

    executeRaw = vi.fn().mockResolvedValue(0);

    transaction = vi.fn(async (callback) =>
      callback({ $executeRaw: executeRaw }),
    );

    disconnect = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(async () => {
    try {
      for (const release of releases) {
        release();
      }

      if (context) {
        await closeContext();
      }
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('does not register maintenance without its module', async () => {
    await initialize(false);

    expect(registry.getIntervals()).toEqual([]);

    await vi.advanceTimersByTimeAsync(INTERVAL * 2);

    expect(cleanup).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('registers exactly one named interval', async () => {
    await initialize();

    expect(registry.getIntervals()).toEqual([NAME]);
    expect(registry.getInterval(NAME)).toBeDefined();
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('does not execute before five minutes', async () => {
    await initialize();

    await vi.advanceTimersByTimeAsync(INTERVAL - 1);

    expect(cleanup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('executes one batch per scheduled interval', async () => {
    await initialize();

    cleanup.mockResolvedValue({
      deletedChallenges: 500,
    });

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(cleanup).toHaveBeenCalledTimes(3);
  });

  it('passes an active abort signal to scheduled work', async () => {
    await initialize();

    await vi.advanceTimersByTimeAsync(INTERVAL);

    const signal = cleanup.mock.calls[0][0];

    if (!(signal instanceof AbortSignal)) {
      throw new Error('Expected an active AbortSignal.');
    }

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('executes the real cleanup service through injected Prisma', async () => {
    await initialize(true, false);

    expect(transaction).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  it('skips scheduled ticks while cleanup remains active', async () => {
    await initialize();

    const pending = pendingCleanup();

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(cleanup).toHaveBeenCalledTimes(1);

    pending.resolve();

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('prevents overlap between manual and scheduled work', async () => {
    await initialize();

    const pending = pendingCleanup();

    const scheduler = context!.get(
      GoogleChallengeCleanupScheduler,
    );

    const operation = scheduler.runCleanup();

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(cleanup).toHaveBeenCalledTimes(1);

    pending.resolve();
    await operation;

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('recovers after a scheduled cleanup failure', async () => {
    await initialize();

    cleanup.mockRejectedValueOnce(
      new Error('private database diagnostic'),
    );

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(Logger.prototype.error)
      .toHaveBeenCalledExactlyOnceWith(
        'Google challenge cleanup execution failed.',
      );

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('removes the interval during shutdown', async () => {
    await initialize();

    await closeContext();

    expect(registry.getIntervals()).toEqual([]);

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('aborts active work and waits before Prisma shutdown', async () => {
    await initialize();

    const pending = pendingCleanup();

    await vi.advanceTimersByTimeAsync(INTERVAL);

    const signal = cleanup.mock.calls[0][0];

    if (!(signal instanceof AbortSignal)) {
      throw new Error('Expected an active AbortSignal.');
    }

    let closed = false;

    const shutdown = closeContext().then(() => {
      closed = true;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);

      expect(signal.aborted).toBe(true);
      expect(closed).toBe(false);
      expect(disconnect).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(INTERVAL * 2);

      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve();
      await shutdown;
    }

    expect(closed).toBe(true);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(registry.getIntervals()).toEqual([]);
  });

  it('removes scheduled intervals before Prisma shutdown', async () => {
    await initialize();

    let intervalsAtDisconnect: string[] | undefined;

    disconnect.mockImplementation(async () => {
      intervalsAtDisconnect = registry.getIntervals();
    });

    await closeContext();

    expect(intervalsAtDisconnect).toEqual([]);
  });

  it('does not resume maintenance after shutdown', async () => {
    await initialize();

    const scheduler = context!.get(
      GoogleChallengeCleanupScheduler,
    );

    await vi.advanceTimersByTimeAsync(INTERVAL);

    await closeContext();

    await scheduler.runCleanup();
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

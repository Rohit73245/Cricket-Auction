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

import type {
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

import {
  GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
  GoogleEnrollmentCleanupScheduler,
} from './google-enrollment-cleanup.scheduler.js';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe('GoogleEnrollmentCleanupScheduler', () => {
  let scheduler: GoogleEnrollmentCleanupScheduler;
  let cleanup: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    cleanup = vi.fn().mockResolvedValue({
      deletedEnrollments: 0,
    });

    vi.spyOn(
      Logger.prototype,
      'error',
    ).mockImplementation(() => undefined);

    scheduler = new GoogleEnrollmentCleanupScheduler({
      cleanupExpiredEnrollments: cleanup,
    } as unknown as GoogleEnrollmentCleanupService);
  });

  afterEach(async () => {
    await scheduler.onModuleDestroy();
    vi.restoreAllMocks();
  });

  it('uses a dedicated scheduler name', () => {
    expect(
      GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME,
    ).toBe('google-auth-expired-enrollment-cleanup');
  });

  it('registers a five-minute interval', () => {
    const method =
      GoogleEnrollmentCleanupScheduler.prototype.runCleanup;

    expect(
      Reflect.getMetadata(
        'SCHEDULE_INTERVAL_OPTIONS',
        method,
      ),
    ).toEqual({ timeout: 300000 });

    expect(
      Reflect.getMetadata(
        'SCHEDULER_NAME',
        method,
      ),
    ).toBe(GOOGLE_ENROLLMENT_CLEANUP_INTERVAL_NAME);
  });

  it('does not execute cleanup during construction', () => {
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('executes one cleanup batch per invocation', async () => {
    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('passes an active shutdown signal', async () => {
    await scheduler.runCleanup();

    const signal = cleanup.mock.calls[0][0];

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('does not automatically drain additional batches', async () => {
    cleanup.mockResolvedValue({
      deletedEnrollments: 500,
    });

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('permits subsequent completed executions', async () => {
    await scheduler.runCleanup();
    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('prevents overlapping executions', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 10 };
    });

    const first = scheduler.runCleanup();

    try {
      await scheduler.runCleanup();
      await scheduler.runCleanup();

      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve();
      await first;
    }
  });

  it('prevents simultaneous invocations before execution begins', async () => {
    await Promise.all(
      Array.from(
        { length: 20 },
        () => scheduler.runCleanup(),
      ),
    );

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('allows another invocation after active work settles', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 0 };
    });

    const first = scheduler.runCleanup();

    try {
      await scheduler.runCleanup();
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve();
      await first;
    }

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('sanitizes asynchronous cleanup failures', async () => {
    cleanup.mockRejectedValueOnce(
      new Error('private database diagnostic'),
    );

    await expect(
      scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    expect(Logger.prototype.error)
      .toHaveBeenCalledExactlyOnceWith(
        'Google enrollment cleanup execution failed.',
      );
  });

  it('sanitizes synchronous cleanup failures', async () => {
    cleanup.mockImplementationOnce(() => {
      throw new Error('private enrollment hash');
    });

    await expect(
      scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    expect(Logger.prototype.error)
      .toHaveBeenCalledExactlyOnceWith(
        'Google enrollment cleanup execution failed.',
      );
  });

  it('recovers after a failed execution', async () => {
    cleanup.mockRejectedValueOnce(
      new Error('private diagnostic'),
    );

    await scheduler.runCleanup();
    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('does not expose failures from logging', async () => {
    cleanup.mockRejectedValueOnce(
      new Error('private diagnostic'),
    );

    vi.mocked(Logger.prototype.error)
      .mockImplementationOnce(() => {
        throw new Error('logger unavailable');
      });

    await expect(
      scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('does not log successful cleanup', async () => {
    await scheduler.runCleanup();

    expect(Logger.prototype.error)
      .not.toHaveBeenCalled();
  });

  it('supports shutdown before any invocation', async () => {
    await scheduler.onModuleDestroy();
    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('prevents deferred execution after shutdown begins', async () => {
    const operation = scheduler.runCleanup();

    await scheduler.onModuleDestroy();
    await operation;

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('aborts the active cleanup signal during shutdown', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 0 };
    });

    const operation = scheduler.runCleanup();

    await Promise.resolve();

    const signal = cleanup.mock.calls[0][0];
    const shutdown = scheduler.onModuleDestroy();

    try {
      expect(signal.aborted).toBe(true);
    } finally {
      pending.resolve();
      await operation;
      await shutdown;
    }
  });

  it('waits for active cleanup during shutdown', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 12 };
    });

    const operation = scheduler.runCleanup();

    await Promise.resolve();

    let finished = false;

    const shutdown = scheduler.onModuleDestroy()
      .then(() => {
        finished = true;
      });

    try {
      await Promise.resolve();
      expect(finished).toBe(false);
    } finally {
      pending.resolve();
      await operation;
      await shutdown;
    }

    expect(finished).toBe(true);
  });

  it('rejects new work while shutdown is waiting', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 0 };
    });

    const operation = scheduler.runCleanup();

    await Promise.resolve();

    const shutdown = scheduler.onModuleDestroy();

    try {
      await scheduler.runCleanup();
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve();
      await operation;
      await shutdown;
    }
  });

  it('remains stopped after shutdown completes', async () => {
    await scheduler.runCleanup();
    await scheduler.onModuleDestroy();

    await scheduler.runCleanup();
    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('supports repeated shutdown calls', async () => {
    await Promise.all([
      scheduler.onModuleDestroy(),
      scheduler.onModuleDestroy(),
      scheduler.onModuleDestroy(),
    ]);

    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('waits safely for failed active work during shutdown', async () => {
    const pending = deferred();

    cleanup.mockImplementationOnce(async () => {
      await pending.promise;
      return { deletedEnrollments: 0 };
    });

    const operation = scheduler.runCleanup();

    await Promise.resolve();

    const shutdown = scheduler.onModuleDestroy();

    pending.reject(
      new Error('private database failure'),
    );

    await expect(operation).resolves.toBeUndefined();
    await expect(shutdown).resolves.toBeUndefined();

    expect(Logger.prototype.error)
      .toHaveBeenCalledExactlyOnceWith(
        'Google enrollment cleanup execution failed.',
      );
  });

  it('shares the shutdown signal across executions', async () => {
    await scheduler.runCleanup();
    await scheduler.runCleanup();

    expect(cleanup.mock.calls[0][0])
      .toBe(cleanup.mock.calls[1][0]);
  });

  it('keeps independent scheduler instances isolated', async () => {
    const otherCleanup = vi.fn().mockResolvedValue({
      deletedEnrollments: 0,
    });

    const other = new GoogleEnrollmentCleanupScheduler({
      cleanupExpiredEnrollments: otherCleanup,
    } as unknown as GoogleEnrollmentCleanupService);

    try {
      await scheduler.onModuleDestroy();

      await other.runCleanup();

      expect(cleanup).not.toHaveBeenCalled();
      expect(otherCleanup).toHaveBeenCalledTimes(1);
      expect(
        otherCleanup.mock.calls[0][0].aborted,
      ).toBe(false);
    } finally {
      await other.onModuleDestroy();
    }
  });
});

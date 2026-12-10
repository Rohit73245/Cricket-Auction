import 'reflect-metadata';

import {
  Logger,
} from '@nestjs/common';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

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

// Metadata keys verified against @nestjs/schedule 12.0.3.
const SCHEDULE_INTERVAL_OPTIONS = 'SCHEDULE_INTERVAL_OPTIONS';
const SCHEDULER_NAME = 'SCHEDULER_NAME';

function result(
  overrides: Partial<AccountLoginCleanupResult> = {},
): AccountLoginCleanupResult {
  return Object.freeze({
    discoveredCandidates: 0,
    processedAccounts: 0,
    skippedAccounts: 0,
    failedAccounts: 0,
    deletedAttempts: 0,
    ...overrides,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve,
    reject,
  };
}

function fixture() {
  const cleanupExpiredAttempts = vi.fn(
    async (): Promise<AccountLoginCleanupResult> =>
      result(),
  );

  const service = {
    cleanupExpiredAttempts,
  } as unknown as AccountLoginCleanupService;

  const warn = vi.spyOn(
    Logger.prototype,
    'warn',
  ).mockImplementation(() => undefined);

  const error = vi.spyOn(
    Logger.prototype,
    'error',
  ).mockImplementation(() => undefined);

  const log = vi.spyOn(
    Logger.prototype,
    'log',
  ).mockImplementation(() => undefined);

  const scheduler =
    new AccountLoginCleanupScheduler(service);

  return {
    scheduler,
    service,
    cleanupExpiredAttempts,
    warn,
    error,
    log,
  };
}

const WARNING =
  'Account login cleanup completed with account failures.';

const ERROR =
  'Account login cleanup execution failed.';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AccountLoginCleanupScheduler', () => {
  it('registers the correct named interval metadata', () => {
    const handler =
      AccountLoginCleanupScheduler.prototype.runCleanup;

    expect(
      Reflect.getMetadata(SCHEDULER_NAME, handler),
    ).toBe(ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME);

    expect(
      ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    ).toBe('account-login-expired-attempt-cleanup');
  });

  it('uses the approved five-minute policy interval', () => {
    const handler =
      AccountLoginCleanupScheduler.prototype.runCleanup;

    expect(
      ACCOUNT_LOGIN_RATE_LIMIT.cleanupIntervalMs,
    ).toBe(300_000);

    expect(
      Reflect.getMetadata(
        SCHEDULE_INTERVAL_OPTIONS,
        handler,
      ),
    ).toEqual({
      timeout: ACCOUNT_LOGIN_RATE_LIMIT.cleanupIntervalMs,
    });
  });

  it('calls cleanup exactly once per invocation', async () => {
    const f = fixture();

    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(1);

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it('returns no cleanup result to callers', async () => {
    const f = fixture();

    await expect(
      f.scheduler.runCleanup(),
    ).resolves.toBeUndefined();
  });

  it('completes empty cleanup silently', async () => {
    const f = fixture();

    await f.scheduler.runCleanup();

    expect(f.warn).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('completes successful deletion silently', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValue(
      result({
        discoveredCandidates: 5,
        processedAccounts: 2,
        deletedAttempts: 5,
      }),
    );

    await f.scheduler.runCleanup();

    expect(f.warn).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('does not warn about skipped accounts', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValue(
      result({
        discoveredCandidates: 3,
        skippedAccounts: 2,
      }),
    );

    await f.scheduler.runCleanup();

    expect(f.warn).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('logs one warning for a partial account failure', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValue(
      result({
        discoveredCandidates: 3,
        processedAccounts: 1,
        failedAccounts: 1,
        deletedAttempts: 2,
      }),
    );

    await f.scheduler.runCleanup();

    expect(f.warn).toHaveBeenCalledTimes(1);
    expect(f.warn.mock.calls).toEqual([[WARNING]]);
  });

  it('logs one warning for multiple account failures', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValue(
      result({
        discoveredCandidates: 5,
        failedAccounts: 5,
      }),
    );

    await f.scheduler.runCleanup();

    expect(f.warn.mock.calls).toEqual([[WARNING]]);
  });

  it('does not log an error for partial account failures', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValue(
      result({
        discoveredCandidates: 2,
        processedAccounts: 1,
        failedAccounts: 1,
        deletedAttempts: 1,
      }),
    );

    await f.scheduler.runCleanup();

    expect(f.warn).toHaveBeenCalledTimes(1);
    expect(f.error).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('handles rejected cleanup with a sanitized error', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockRejectedValue(
      new Error('Synthetic database failure'),
    );

    await expect(
      f.scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    expect(f.error.mock.calls).toEqual([[ERROR]]);
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('handles a synchronous cleanup exception', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockImplementation(() => {
      throw new Error('Synthetic synchronous failure');
    });

    await expect(
      f.scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    expect(f.error.mock.calls).toEqual([[ERROR]]);
  });

  it('handles a non-Error rejection', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockRejectedValue({
      message: 'Synthetic rejection',
      code: 'SYNTHETIC',
    });

    await expect(
      f.scheduler.runCleanup(),
    ).resolves.toBeUndefined();

    expect(f.error.mock.calls).toEqual([[ERROR]]);
  });

  it('never logs sensitive exception details', async () => {
    const f = fixture();

    const sensitive = new Error(
      'synthetic-password synthetic-token synthetic-account',
    );

    sensitive.stack =
      'synthetic-stack synthetic-database-url';

    f.cleanupExpiredAttempts.mockRejectedValue(
      sensitive,
    );

    await f.scheduler.runCleanup();

    expect(f.error.mock.calls).toEqual([[ERROR]]);
    expect(f.warn).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('skips a concurrent invocation while cleanup is pending', async () => {
    const f = fixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanupExpiredAttempts.mockReturnValueOnce(
      pending.promise,
    );

    const first = f.scheduler.runCleanup();

    try {
      await f.scheduler.runCleanup();

      expect(f.cleanupExpiredAttempts)
        .toHaveBeenCalledTimes(1);

      expect(f.warn).not.toHaveBeenCalled();
      expect(f.error).not.toHaveBeenCalled();
    } finally {
      pending.resolve(result());
      await first;
    }
  });

  it('skips multiple overlapping invocations', async () => {
    const f = fixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanupExpiredAttempts.mockReturnValueOnce(
      pending.promise,
    );

    const first = f.scheduler.runCleanup();

    try {
      await Promise.all(
        Array.from(
          { length: 10 },
          () => f.scheduler.runCleanup(),
        ),
      );

      expect(f.cleanupExpiredAttempts)
        .toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(result());
      await first;
    }
  });

  it('releases the guard after successful cleanup', async () => {
    const f = fixture();

    await f.scheduler.runCleanup();
    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(2);
  });

  it('releases the guard after partial account failure', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockResolvedValueOnce(
      result({
        discoveredCandidates: 1,
        failedAccounts: 1,
      }),
    );

    await f.scheduler.runCleanup();
    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(2);

    expect(f.warn.mock.calls).toEqual([[WARNING]]);
    expect(f.error).not.toHaveBeenCalled();
  });

  it('releases the guard after rejected cleanup', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockRejectedValueOnce(
      new Error('Synthetic failure'),
    );

    await f.scheduler.runCleanup();
    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(2);

    expect(f.error.mock.calls).toEqual([[ERROR]]);
  });

  it('releases the guard after a synchronous exception', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockImplementationOnce(() => {
      throw new Error('Synthetic failure');
    });

    await f.scheduler.runCleanup();
    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(2);

    expect(f.error.mock.calls).toEqual([[ERROR]]);
  });

  it('does not release the active guard from a skipped invocation', async () => {
    const f = fixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanupExpiredAttempts.mockReturnValueOnce(
      pending.promise,
    );

    const first = f.scheduler.runCleanup();

    try {
      await f.scheduler.runCleanup();
      await f.scheduler.runCleanup();

      expect(f.cleanupExpiredAttempts)
        .toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(result());
      await first;
    }

    await f.scheduler.runCleanup();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(2);
  });

  it('maintains independent guards across scheduler instances', async () => {
    const f = fixture();
    const pending = deferred<AccountLoginCleanupResult>();

    const secondScheduler =
      new AccountLoginCleanupScheduler(f.service);

    f.cleanupExpiredAttempts.mockReturnValueOnce(
      pending.promise,
    );

    const first = f.scheduler.runCleanup();

    try {
      await secondScheduler.runCleanup();

      expect(f.cleanupExpiredAttempts)
        .toHaveBeenCalledTimes(2);

      await f.scheduler.runCleanup();

      expect(f.cleanupExpiredAttempts)
        .toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve(result());
      await first;
    }
  });

  it('does not execute cleanup during construction', () => {
    const f = fixture();

    expect(f.cleanupExpiredAttempts)
      .not.toHaveBeenCalled();

    expect(f.warn).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });

  it('does not automatically retry a failed execution', async () => {
    const f = fixture();

    f.cleanupExpiredAttempts.mockRejectedValue(
      new Error('Synthetic failure'),
    );

    await f.scheduler.runCleanup();
    await Promise.resolve();

    expect(f.cleanupExpiredAttempts)
      .toHaveBeenCalledTimes(1);

    expect(f.error.mock.calls).toEqual([[ERROR]]);
  });
});


describe('AccountLoginCleanupScheduler shutdown lifecycle', () => {
  const successfulResult = {
    discoveredCandidates: 1,
    processedAccounts: 1,
    skippedAccounts: 0,
    failedAccounts: 0,
    deletedAttempts: 1,
  };

  function shutdownFixture() {
    const cleanup = vi.fn(
      async () => successfulResult,
    );

    const scheduler = new AccountLoginCleanupScheduler({
      cleanupExpiredAttempts: cleanup,
    } as unknown as ConstructorParameters<
      typeof AccountLoginCleanupScheduler
    >[0]);

    return { scheduler, cleanup };
  }

  function pendingCleanup() {
    let resolve!: (value: typeof successfulResult) => void;
    let reject!: (reason: unknown) => void;

    const promise = new Promise<typeof successfulResult>(
      (resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      },
    );

    return { promise, resolve, reject };
  }

  it('prevents cleanup when shutdown occurs before the first trigger', async () => {
    const { scheduler, cleanup } = shutdownFixture();

    await scheduler.onModuleDestroy();
    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('waits for an active cleanup operation during shutdown', async () => {
    const { scheduler, cleanup } = shutdownFixture();
    const pending = pendingCleanup();

    cleanup.mockReturnValueOnce(pending.promise);

    const execution = scheduler.runCleanup();
    await Promise.resolve();

    expect(cleanup).toHaveBeenCalledTimes(1);

    let destroyed = false;

    const shutdown = scheduler.onModuleDestroy().then(() => {
      destroyed = true;
    });

    try {
      await Promise.resolve();
      expect(destroyed).toBe(false);
    } finally {
      pending.resolve(successfulResult);
      await Promise.all([execution, shutdown]);
    }

    expect(destroyed).toBe(true);
  });

  it('ignores new cleanup triggers while shutdown is waiting', async () => {
    const { scheduler, cleanup } = shutdownFixture();
    const pending = pendingCleanup();

    cleanup.mockReturnValueOnce(pending.promise);

    const execution = scheduler.runCleanup();
    await Promise.resolve();

    const shutdown = scheduler.onModuleDestroy();

    try {
      await scheduler.runCleanup();
      await scheduler.runCleanup();

      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(successfulResult);
      await Promise.all([execution, shutdown]);
    }
  });

  it('makes repeated shutdown calls wait for active work', async () => {
    const { scheduler, cleanup } = shutdownFixture();
    const pending = pendingCleanup();

    cleanup.mockReturnValueOnce(pending.promise);

    const execution = scheduler.runCleanup();
    await Promise.resolve();

    let completed = 0;

    const first = scheduler.onModuleDestroy().then(() => {
      completed++;
    });

    const second = scheduler.onModuleDestroy().then(() => {
      completed++;
    });

    try {
      await Promise.resolve();
      expect(completed).toBe(0);
    } finally {
      pending.resolve(successfulResult);
      await Promise.all([execution, first, second]);
    }

    expect(completed).toBe(2);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('completes shutdown after successful cleanup', async () => {
    const { scheduler, cleanup } = shutdownFixture();

    await scheduler.runCleanup();

    await expect(
      scheduler.onModuleDestroy(),
    ).resolves.toBeUndefined();

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('completes shutdown safely when active cleanup rejects', async () => {
    const errorSpy = vi.spyOn(
      Logger.prototype,
      'error',
    ).mockImplementation(() => undefined);

    const { scheduler, cleanup } = shutdownFixture();
    const pending = pendingCleanup();

    cleanup.mockReturnValueOnce(pending.promise);

    const execution = scheduler.runCleanup();
    await Promise.resolve();

    const shutdown = scheduler.onModuleDestroy();

    pending.reject(new Error('synthetic cleanup rejection'));

    await expect(execution).resolves.toBeUndefined();
    await expect(shutdown).resolves.toBeUndefined();

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Account login cleanup execution failed.',
    );
  });

  it('completes shutdown safely after synchronous cleanup failure', async () => {
    const errorSpy = vi.spyOn(
      Logger.prototype,
      'error',
    ).mockImplementation(() => undefined);

    const { scheduler, cleanup } = shutdownFixture();

    cleanup.mockImplementationOnce(() => {
      throw new Error('synthetic synchronous failure');
    });

    const execution = scheduler.runCleanup();
    await Promise.resolve();
    const shutdown = scheduler.onModuleDestroy();

    await expect(execution).resolves.toBeUndefined();
    await expect(shutdown).resolves.toBeUndefined();

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Account login cleanup execution failed.',
    );
  });

  it('observes active work when shutdown immediately follows scheduling', async () => {
    const { scheduler, cleanup } = shutdownFixture();

    const execution = scheduler.runCleanup();
    const shutdown = scheduler.onModuleDestroy();

    await expect(execution).resolves.toBeUndefined();
    await expect(shutdown).resolves.toBeUndefined();

    expect(cleanup).not.toHaveBeenCalled();

    await scheduler.runCleanup();

    expect(cleanup).not.toHaveBeenCalled();
  });

  it('permanently prevents new cleanup after shutdown completes', async () => {
    const { scheduler, cleanup } = shutdownFixture();

    await scheduler.runCleanup();
    await scheduler.onModuleDestroy();

    await Promise.all([
      scheduler.runCleanup(),
      scheduler.runCleanup(),
      scheduler.onModuleDestroy(),
    ]);

    await scheduler.runCleanup();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('keeps shutdown state independent between scheduler instances', async () => {
    const first = shutdownFixture();
    const second = shutdownFixture();

    await first.scheduler.onModuleDestroy();

    await Promise.all([
      first.scheduler.runCleanup(),
      second.scheduler.runCleanup(),
    ]);

    expect(first.cleanup).not.toHaveBeenCalled();
    expect(second.cleanup).toHaveBeenCalledTimes(1);

    await second.scheduler.onModuleDestroy();
    await second.scheduler.runCleanup();

    expect(second.cleanup).toHaveBeenCalledTimes(1);
  });
});


describe('AccountLoginCleanupScheduler cooperative cancellation', () => {
  function cancellationFixture() {
    const cleanup = vi.fn(
      async (
        _signal?: AbortSignal,
      ): Promise<AccountLoginCleanupResult> => result(),
    );

    const scheduler = new AccountLoginCleanupScheduler({
      cleanupExpiredAttempts: cleanup,
    } as unknown as AccountLoginCleanupService);

    return { scheduler, cleanup };
  }

  it('passes a non-aborted cancellation signal to the cleanup service', async () => {
    const f = cancellationFixture();

    await f.scheduler.runCleanup();

    expect(f.cleanup).toHaveBeenCalledTimes(1);

    const signal = f.cleanup.mock.calls[0]?.[0];

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await f.scheduler.onModuleDestroy();
  });

  it('immediately aborts the active cleanup signal during shutdown', async () => {
    const f = cancellationFixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanup.mockReturnValueOnce(pending.promise);

    const execution = f.scheduler.runCleanup();

    await Promise.resolve();

    const signal = f.cleanup.mock.calls[0]?.[0];

    let shutdown: Promise<void> | undefined;

    try {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);

      shutdown = f.scheduler.onModuleDestroy();

      expect(signal?.aborted).toBe(true);
    } finally {
      pending.resolve(result());

      await Promise.all([
        execution,
        shutdown ?? f.scheduler.onModuleDestroy(),
      ]);
    }
  });

  it('does not deliver a signal when shutdown cancels deferred execution', async () => {
    const f = cancellationFixture();

    const execution = f.scheduler.runCleanup();
    const shutdown = f.scheduler.onModuleDestroy();

    await Promise.all([execution, shutdown]);

    expect(f.cleanup).not.toHaveBeenCalled();

    await f.scheduler.runCleanup();

    expect(f.cleanup).not.toHaveBeenCalled();
  });

  it('waits for active cleanup settlement after signalling cancellation', async () => {
    const f = cancellationFixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanup.mockReturnValueOnce(pending.promise);

    const execution = f.scheduler.runCleanup();

    await Promise.resolve();

    const signal = f.cleanup.mock.calls[0]?.[0];

    let shutdownFinished = false;

    const shutdown = f.scheduler.onModuleDestroy().then(() => {
      shutdownFinished = true;
    });

    try {
      expect(signal?.aborted).toBe(true);

      await Promise.resolve();
      await Promise.resolve();

      expect(shutdownFinished).toBe(false);

      await f.scheduler.runCleanup();

      expect(f.cleanup).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(result());

      await Promise.all([execution, shutdown]);
    }

    expect(shutdownFinished).toBe(true);
  });

  it('emits only one abort notification across repeated shutdown calls', async () => {
    const f = cancellationFixture();
    const pending = deferred<AccountLoginCleanupResult>();

    f.cleanup.mockReturnValueOnce(pending.promise);

    const execution = f.scheduler.runCleanup();

    await Promise.resolve();

    const signal = f.cleanup.mock.calls[0]?.[0];
    const onAbort = vi.fn();

    const shutdowns: Promise<void>[] = [];

    try {
      expect(signal).toBeInstanceOf(AbortSignal);

      signal?.addEventListener('abort', onAbort);

      shutdowns.push(
        f.scheduler.onModuleDestroy(),
        f.scheduler.onModuleDestroy(),
        f.scheduler.onModuleDestroy(),
      );

      expect(signal?.aborted).toBe(true);
      expect(onAbort).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(result());

      await Promise.all([
        execution,
        ...shutdowns,
        f.scheduler.onModuleDestroy(),
      ]);

      signal?.removeEventListener('abort', onAbort);
    }

    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it('keeps cancellation signals independent across scheduler instances', async () => {
    const first = cancellationFixture();
    const second = cancellationFixture();

    const firstPending =
      deferred<AccountLoginCleanupResult>();

    const secondPending =
      deferred<AccountLoginCleanupResult>();

    first.cleanup.mockReturnValueOnce(firstPending.promise);
    second.cleanup.mockReturnValueOnce(secondPending.promise);

    const firstExecution = first.scheduler.runCleanup();
    const secondExecution = second.scheduler.runCleanup();

    await Promise.resolve();

    const firstSignal = first.cleanup.mock.calls[0]?.[0];
    const secondSignal = second.cleanup.mock.calls[0]?.[0];

    let firstShutdown: Promise<void> | undefined;

    try {
      expect(firstSignal).toBeInstanceOf(AbortSignal);
      expect(secondSignal).toBeInstanceOf(AbortSignal);

      expect(firstSignal).not.toBe(secondSignal);

      expect(firstSignal?.aborted).toBe(false);
      expect(secondSignal?.aborted).toBe(false);

      firstShutdown = first.scheduler.onModuleDestroy();

      expect(firstSignal?.aborted).toBe(true);
      expect(secondSignal?.aborted).toBe(false);

      firstPending.resolve(result());

      await Promise.all([
        firstExecution,
        firstShutdown,
      ]);

      expect(secondSignal?.aborted).toBe(false);
    } finally {
      firstPending.resolve(result());
      secondPending.resolve(result());

      await Promise.all([
        firstExecution,
        secondExecution,
        firstShutdown ?? first.scheduler.onModuleDestroy(),
        second.scheduler.onModuleDestroy(),
      ]);
    }

    expect(firstSignal?.aborted).toBe(true);
    expect(secondSignal?.aborted).toBe(true);
  });
});

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  PasswordOperationQueueService,
} from './password-operation-queue.service.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

function assertUnavailable(error: unknown): void {
  expect(error).toBeInstanceOf(
    ServiceUnavailableException,
  );

  const exception =
    error as ServiceUnavailableException;

  expect(exception.getStatus()).toBe(503);

  expect(exception.message).toBe(
    'Authentication temporarily unavailable. Please try again.',
  );
}

describe('Password queue graceful shutdown', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shuts down immediately when idle', async () => {
    const queue = new PasswordOperationQueueService();

    await expect(
      queue.onModuleDestroy(),
    ).resolves.toBeUndefined();
  });

  it('rejects new work after shutdown', async () => {
    const queue = new PasswordOperationQueueService();

    await queue.onModuleDestroy();

    const operation = vi.fn(() => 1);

    const error = await queue.run(operation)
      .catch(reason => reason);

    assertUnavailable(error);

    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects all twenty waiting operations', async () => {
    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const operation = vi.fn(() => 3);

    const waiting = Array.from(
      { length: 20 },
      () => queue.run(operation)
        .catch(error => error),
    );

    const shutdown = queue.onModuleDestroy();

    for (const error of await Promise.all(waiting)) {
      assertUnavailable(error);
    }

    expect(operation).not.toHaveBeenCalled();

    blocker.resolve(1);

    await Promise.all(active);
    await shutdown;

    expect(operation).not.toHaveBeenCalled();
  });

  it('allows active operations to complete', async () => {
    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const p1 = queue.run(() => first.promise);
    const p2 = queue.run(() => second.promise);

    const shutdown = queue.onModuleDestroy();

    let finished = false;

    void shutdown.then(() => {
      finished = true;
    });

    first.resolve(1);

    await expect(p1).resolves.toBe(1);

    await flush();

    expect(finished).toBe(false);

    second.resolve(2);

    await expect(p2).resolves.toBe(2);

    await shutdown;

    expect(finished).toBe(true);
  });

  it('handles active operation rejection during shutdown', async () => {
    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const observed = queue.run(() => blocker.promise)
      .catch(error => error);

    const shutdown = queue.onModuleDestroy();

    const failure = new Error('Synthetic failure');

    blocker.reject(failure);

    expect(await observed).toBe(failure);

    await expect(shutdown).resolves.toBeUndefined();
  });

  it('makes repeated shutdown requests idempotent', async () => {
    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = queue.run(() => blocker.promise);

    const first = queue.onModuleDestroy();

    const second = queue.onModuleDestroy();

    expect(first).toBe(second);

    blocker.resolve(1);

    await active;
    await first;

    expect(queue.onModuleDestroy()).toBe(first);
  });

  it('clears waiting timers during shutdown', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const waiting = Array.from(
      { length: 20 },
      () => queue.run(() => 3)
        .catch(error => error),
    );

    expect(vi.getTimerCount()).toBe(20);

    const shutdown = queue.onModuleDestroy();

    expect(vi.getTimerCount()).toBe(1);

    await Promise.all(waiting);

    blocker.resolve(1);

    await Promise.all(active);
    await shutdown;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds shutdown waiting to five seconds', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = queue.run(() => blocker.promise);

    let finished = false;

    const shutdown = queue.onModuleDestroy()
      .then(() => {
        finished = true;
      });

    await vi.advanceTimersByTimeAsync(4999);

    expect(finished).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    await shutdown;

    expect(finished).toBe(true);

    blocker.resolve(1);

    await expect(active).resolves.toBe(1);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('never accepts new work after shutdown timeout', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const shutdown = queue.onModuleDestroy();

    await vi.advanceTimersByTimeAsync(5000);

    await shutdown;

    const operation = vi.fn(() => 3);

    assertUnavailable(
      await queue.run(operation)
        .catch(error => error),
    );

    blocker.resolve(1);

    await Promise.all(active);

    assertUnavailable(
      await queue.run(operation)
        .catch(error => error),
    );

    expect(operation).not.toHaveBeenCalled();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects work submitted while shutdown is waiting', async () => {
    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = queue.run(() => blocker.promise);

    const shutdown = queue.onModuleDestroy();

    const operation = vi.fn(() => 3);

    assertUnavailable(
      await queue.run(operation)
        .catch(error => error),
    );

    expect(operation).not.toHaveBeenCalled();

    blocker.resolve(1);

    await active;
    await shutdown;
  });
});

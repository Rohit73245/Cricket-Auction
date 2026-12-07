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

describe('PasswordOperationQueueService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns an asynchronous operation result', async () => {
    const queue = new PasswordOperationQueueService();

    await expect(
      queue.run(async () => 'completed'),
    ).resolves.toBe('completed');
  });

  it('returns a synchronous operation result', async () => {
    const queue = new PasswordOperationQueueService();

    await expect(
      queue.run(() => 42),
    ).resolves.toBe(42);
  });

  it('allows two simultaneous active operations', async () => {
    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const a = vi.fn(() => first.promise);
    const b = vi.fn(() => second.promise);

    const p1 = queue.run(a);
    const p2 = queue.run(b);

    await flush();

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    first.resolve(1);
    second.resolve(2);

    await expect(
      Promise.all([p1, p2]),
    ).resolves.toEqual([1, 2]);
  });

  it('does not start a third operation prematurely', async () => {
    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const third = vi.fn(() => 3);

    const p1 = queue.run(() => first.promise);
    const p2 = queue.run(() => second.promise);
    const p3 = queue.run(third);

    await flush();

    expect(third).not.toHaveBeenCalled();

    first.resolve(1);

    await expect(p3).resolves.toBe(3);

    second.resolve(2);

    await Promise.all([p1, p2]);
  });

  it('starts waiting operations in FIFO order', async () => {
    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const order: number[] = [];

    const p1 = queue.run(() => first.promise);
    const p2 = queue.run(() => second.promise);

    const waiting = [3, 4, 5, 6].map(value =>
      queue.run(() => {
        order.push(value);
        return value;
      }),
    );

    await flush();

    expect(order).toEqual([]);

    first.resolve(1);

    await Promise.all(waiting);

    expect(order).toEqual([3, 4, 5, 6]);

    second.resolve(2);

    await Promise.all([p1, p2]);
  });

  it('releases capacity after asynchronous rejection', async () => {
    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const error = new Error('Synthetic failure');

    const p1 = queue.run(() => first.promise);
    const observed = p1.catch(value => value);

    const p2 = queue.run(() => second.promise);
    const p3 = queue.run(() => 3);

    first.reject(error);

    expect(await observed).toBe(error);

    await expect(p3).resolves.toBe(3);

    second.resolve(2);

    await p2;
  });

  it('releases capacity after a synchronous throw', async () => {
    const queue = new PasswordOperationQueueService();

    const error = new Error('Synthetic failure');

    await expect(
      queue.run(() => {
        throw error;
      }),
    ).rejects.toBe(error);

    await expect(
      queue.run(() => 'recovered'),
    ).resolves.toBe('recovered');
  });

  it('accepts twenty waiting operations and rejects overflow', async () => {
    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const waiting = Array.from(
      { length: 20 },
      (_, index) => queue.run(() => index),
    );

    const overflow = vi.fn(() => 999);

    const error = await queue.run(overflow)
      .catch(value => value);

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(error.getStatus()).toBe(503);

    expect(error.message).toBe(
      'Authentication temporarily unavailable. Please try again.',
    );

    expect(overflow).not.toHaveBeenCalled();

    blocker.resolve(1);

    await Promise.all([...active, ...waiting]);
  });

  it('rejects waiting operations after three seconds', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'performance',
      ],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const p1 = queue.run(() => blocker.promise);
    const p2 = queue.run(() => blocker.promise);

    const operation = vi.fn(() => 3);

    const waiting = queue.run(operation);

    const observed = waiting.catch(error => error);

    await vi.advanceTimersByTimeAsync(3000);

    const error = await observed;

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(error.getStatus()).toBe(503);

    blocker.resolve(1);

    await Promise.all([p1, p2]);

    expect(operation).not.toHaveBeenCalled();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts a waiting operation before its deadline', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'performance',
      ],
    });

    const queue = new PasswordOperationQueueService();

    const first = deferred<number>();
    const second = deferred<number>();

    const p1 = queue.run(() => first.promise);
    const p2 = queue.run(() => second.promise);

    const waiting = queue.run(() => 3);

    await vi.advanceTimersByTimeAsync(2999);

    first.resolve(1);

    await expect(waiting).resolves.toBe(3);

    expect(vi.getTimerCount()).toBe(0);

    second.resolve(2);

    await Promise.all([p1, p2]);
  });

  it('does not release active slots after the waiting timeout', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'performance',
      ],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const p1 = queue.run(() => blocker.promise);
    const p2 = queue.run(() => blocker.promise);

    await vi.advanceTimersByTimeAsync(5000);

    const operation = vi.fn(() => 3);

    const waiting = queue.run(operation);

    await flush();

    expect(operation).not.toHaveBeenCalled();

    blocker.resolve(1);

    await expect(waiting).resolves.toBe(3);

    await Promise.all([p1, p2]);
  });

  it('reuses queue capacity after waiting operations expire', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'performance',
      ],
    });

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const expired = Array.from(
      { length: 20 },
      () => queue.run(() => 1)
        .catch(error => error),
    );

    await vi.advanceTimersByTimeAsync(3000);

    const errors = await Promise.all(expired);

    for (const error of errors) {
      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );
    }

    const replacement = queue.run(() => 42);

    blocker.resolve(1);

    await expect(replacement).resolves.toBe(42);

    await Promise.all(active);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects expired work even if its timer has not executed', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
      ],
    });

    const clock = vi.spyOn(performance, 'now');

    clock.mockReturnValue(100);

    const queue = new PasswordOperationQueueService();

    const blocker = deferred<number>();

    const p1 = queue.run(() => blocker.promise);
    const p2 = queue.run(() => blocker.promise);

    const operation = vi.fn(() => 3);

    const observed = queue.run(operation)
      .catch(error => error);

    clock.mockReturnValue(3100);

    blocker.resolve(1);

    const error = await observed;

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(operation).not.toHaveBeenCalled();

    await Promise.all([p1, p2]);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('never exceeds two active operations across a full queue', async () => {
    const queue = new PasswordOperationQueueService();

    let active = 0;
    let peak = 0;

    const operations = Array.from(
      { length: 22 },
      (_, index) => queue.run(async () => {
        active++;

        peak = Math.max(peak, active);

        try {
          await new Promise<void>(resolve =>
            setTimeout(resolve, 2),
          );

          return index;
        } finally {
          active--;
        }
      }),
    );

    const results = await Promise.all(operations);

    expect(results).toEqual(
      Array.from({ length: 22 }, (_, index) => index),
    );

    expect(peak).toBe(2);

    expect(active).toBe(0);
  });
});

import { describe, expect, it, vi } from 'vitest';

import {
  BROWSER_AUTH_LOCK_NAME,
  BrowserAuthLock,
} from './browser-auth-lock';

import {
  BrowserAuthNotification,
  isBrowserAuthNotification,
} from './browser-auth-notification';

function lockFixture() {
  return {
    name: BROWSER_AUTH_LOCK_NAME,
    mode: 'exclusive',
  } as Lock;
}

function manager(
  implementation: (
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => Promise<unknown>,
  ) => Promise<unknown>,
): LockManager {
  return {
    request: vi.fn(implementation),
  } as unknown as LockManager;
}

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>(done => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('browser authentication lock', () => {
  it('requires an exclusive non-queued browser lock', async () => {
    const locks = manager(
      async (_name, _options, callback) =>
        callback(lockFixture()),
    );

    const coordinator = new BrowserAuthLock(locks);
    const operation = vi.fn(async () => 'result');

    expect(await coordinator.run(operation)).toEqual({
      kind: 'COMPLETED',
      value: 'result',
    });

    expect(locks.request).toHaveBeenCalledWith(
      BROWSER_AUTH_LOCK_NAME,
      {
        mode: 'exclusive',
        ifAvailable: true,
      },
      expect.any(Function),
    );

    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('fails closed without Web Locks support', async () => {
    const operation = vi.fn(async () => undefined);

    expect(await new BrowserAuthLock(null).run(operation))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects contention without executing or retrying', async () => {
    const locks = manager(
      async (_name, _options, callback) => callback(null),
    );

    const operation = vi.fn(async () => undefined);

    expect(await new BrowserAuthLock(locks).run(operation))
      .toEqual({ kind: 'BUSY' });

    expect(operation).not.toHaveBeenCalled();
    expect(locks.request).toHaveBeenCalledTimes(1);
  });

  it('rejects overlapping operations in one instance', async () => {
    const wait = deferred();

    const locks = manager(
      async (_name, _options, callback) =>
        callback(lockFixture()),
    );

    const coordinator = new BrowserAuthLock(locks);

    const pending = coordinator.run(async () => {
      await wait.promise;
      return 'first';
    });

    const second = vi.fn(async () => 'second');

    expect(await coordinator.run(second)).toEqual({
      kind: 'BUSY',
    });

    expect(second).not.toHaveBeenCalled();

    wait.resolve();

    expect(await pending).toEqual({
      kind: 'COMPLETED',
      value: 'first',
    });
  });

  it('models contention between independent tabs', async () => {
    const wait = deferred();
    let held = false;

    const locks = manager(
      async (_name, _options, callback) => {
        if (held) {
          return callback(null);
        }

        held = true;

        try {
          return await callback(lockFixture());
        } finally {
          held = false;
        }
      },
    );

    const firstTab = new BrowserAuthLock(locks);
    const secondTab = new BrowserAuthLock(locks);

    const pending = firstTab.run(async () => {
      await wait.promise;
    });

    const operation = vi.fn(async () => 'second');

    expect(await secondTab.run(operation)).toEqual({
      kind: 'BUSY',
    });

    expect(operation).not.toHaveBeenCalled();

    wait.resolve();
    await pending;

    expect(await secondTab.run(operation)).toEqual({
      kind: 'COMPLETED',
      value: 'second',
    });
  });

  it('does not retry after lock acquisition failure', async () => {
    const locks = manager(async () => {
      throw new Error('Unavailable');
    });

    const operation = vi.fn(async () => undefined);

    expect(await new BrowserAuthLock(locks).run(operation))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(operation).not.toHaveBeenCalled();
    expect(locks.request).toHaveBeenCalledTimes(1);
  });

  it('classifies interrupted operations as unconfirmed', async () => {
    const locks = manager(
      async (_name, _options, callback) =>
        callback(lockFixture()),
    );

    const coordinator = new BrowserAuthLock(locks);

    expect(await coordinator.run(async () => {
      throw new Error('Interrupted');
    })).toEqual({ kind: 'UNCONFIRMED' });

    expect(await coordinator.run(async () => 'next'))
      .toEqual({
        kind: 'COMPLETED',
        value: 'next',
      });
  });

  it('rejects an unexpected lock name', async () => {
    const locks = manager(
      async (_name, _options, callback) =>
        callback({
          ...lockFixture(),
          name: 'unrelated',
        }),
    );

    const operation = vi.fn(async () => undefined);

    expect(await new BrowserAuthLock(locks).run(operation))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects a shared lock', async () => {
    const locks = manager(
      async (_name, _options, callback) =>
        callback({
          ...lockFixture(),
          mode: 'shared',
        }),
    );

    const operation = vi.fn(async () => undefined);

    expect(await new BrowserAuthLock(locks).run(operation))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(operation).not.toHaveBeenCalled();
  });
});

const message = {
  version: 1,
  type: 'AUTH_METADATA_CHANGED',
};

function channelFixture() {
  let listener:
    | ((event: MessageEvent<unknown>) => void)
    | null = null;

  const channel = {
    addEventListener: vi.fn(
      (
        _type: string,
        callback: (event: MessageEvent<unknown>) => void,
      ) => {
        listener = callback;
      },
    ),
    removeEventListener: vi.fn(),
    postMessage: vi.fn(),
    close: vi.fn(),
  };

  return {
    channel,
    emit(data: unknown) {
      listener?.({ data } as MessageEvent<unknown>);
    },
    adapter: channel as unknown as BroadcastChannel,
  };
}

describe('browser authentication notifications', () => {
  it('accepts the exact notification format', () => {
    expect(isBrowserAuthNotification(message)).toBe(true);
  });

  it.each([
    null,
    undefined,
    [],
    true,
    'AUTH_METADATA_CHANGED',
    {},
    { ...message, version: 2 },
    { ...message, type: 'LOGIN' },
    { ...message, accessToken: 'synthetic' },
    { ...message, refreshToken: 'synthetic' },
    { ...message, contextSlot: 'synthetic' },
    { ...message, revision: '2' },
    { ...message, userId: 'synthetic' },
    { ...message, operationId: 'synthetic' },
  ])('rejects malformed notification %#', value => {
    expect(isBrowserAuthNotification(value)).toBe(false);
  });

  it('rejects accessors without executing them', () => {
    const getter = vi.fn(() => message.type);

    const value = Object.defineProperty(
      { version: 1 },
      'type',
      { enumerable: true, get: getter },
    );

    expect(isBrowserAuthNotification(value)).toBe(false);
    expect(getter).not.toHaveBeenCalled();
  });

  it('publishes only the fixed non-sensitive message', () => {
    const { channel, adapter } = channelFixture();

    const notification = new BrowserAuthNotification(
      adapter,
      vi.fn(),
    );

    expect(notification.start()).toBe(true);
    expect(notification.publish()).toBe(true);

    expect(channel.postMessage)
      .toHaveBeenCalledExactlyOnceWith(message);
  });

  it('treats messages as invalidation hints only', () => {
    const { adapter, emit } = channelFixture();
    const changed = vi.fn();

    const notification = new BrowserAuthNotification(
      adapter,
      changed,
    );

    notification.start();

    emit({ ...message, token: 'synthetic' });
    expect(changed).not.toHaveBeenCalled();

    emit(message);
    expect(changed).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not register duplicate listeners', () => {
    const { channel, adapter } = channelFixture();

    const notification = new BrowserAuthNotification(
      adapter,
      vi.fn(),
    );

    expect(notification.start()).toBe(true);
    expect(notification.start()).toBe(true);

    expect(channel.addEventListener)
      .toHaveBeenCalledTimes(1);
  });

  it('fails closed without a notification channel', () => {
    const notification = new BrowserAuthNotification(
      null,
      vi.fn(),
    );

    expect(notification.start()).toBe(false);
    expect(notification.publish()).toBe(false);
  });

  it('reports subscription failures', () => {
    const { channel, adapter } = channelFixture();

    channel.addEventListener.mockImplementation(() => {
      throw new Error('Unavailable');
    });

    const notification = new BrowserAuthNotification(
      adapter,
      vi.fn(),
    );

    expect(notification.start()).toBe(false);
    expect(notification.publish()).toBe(false);
  });

  it('reports publishing failures', () => {
    const { channel, adapter } = channelFixture();

    channel.postMessage.mockImplementation(() => {
      throw new Error('Unavailable');
    });

    const notification = new BrowserAuthNotification(
      adapter,
      vi.fn(),
    );

    notification.start();

    expect(notification.publish()).toBe(false);
  });

  it('permanently closes the channel and ignores later messages', () => {
    const { channel, adapter, emit } = channelFixture();
    const changed = vi.fn();

    const notification = new BrowserAuthNotification(
      adapter,
      changed,
    );

    notification.start();
    notification.close();
    notification.close();

    emit(message);

    expect(changed).not.toHaveBeenCalled();
    expect(notification.start()).toBe(false);
    expect(notification.publish()).toBe(false);
    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(channel.removeEventListener)
      .toHaveBeenCalledTimes(1);
  });
});

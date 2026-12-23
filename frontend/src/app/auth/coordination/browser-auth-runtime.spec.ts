import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  createBrowserAuthRuntime,
} from './browser-auth-runtime';

import {
  BROWSER_AUTH_CHANNEL_NAME,
} from './browser-auth-notification';

import {
  BROWSER_COORDINATION_STORAGE_KEY,
} from './browser-coordination-storage';

const REQUEST_ID = '12345678-1234-4234-8234-123456789abc';

function fixture() {
  const changed = vi.fn();
  const postMessage = vi.fn();
  const close = vi.fn();
  const channelAdd = vi.fn();
  const channelRemove = vi.fn();

  const storage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  };

  const channelNames: string[] = [];

  class Channel {
    constructor(name: string) {
      channelNames.push(name);
    }

    postMessage = postMessage;
    close = close;
    addEventListener = channelAdd;
    removeEventListener = channelRemove;
  }

  const environment = {
    isSecureContext: true,
    navigator: {
      locks: {
        request: vi.fn(),
      },
    },
    localStorage: storage,
    crypto: {
      randomUUID: vi.fn(() => REQUEST_ID),
    },
    BroadcastChannel: Channel,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };

  const create = () => createBrowserAuthRuntime(
    environment as unknown as Parameters<
      typeof createBrowserAuthRuntime
    >[0],
    changed,
  );

  return {
    environment,
    storage,
    changed,
    postMessage,
    close,
    channelAdd,
    channelRemove,
    channelNames,
    create,
  };
}

describe('Browser authentication runtime', () => {

  it('blocks retained lock references after closure', async () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    const lock = result.runtime.lock;
    const operation = vi.fn(async () => 'unexpected');

    result.runtime.close();

    expect(await lock.run(operation))
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(operation).not.toHaveBeenCalled();
    expect(f.environment.navigator.locks.request)
      .not.toHaveBeenCalled();
  });

  it('blocks retained storage reads after closure', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    const storage = result.runtime.storage;

    result.runtime.close();
    f.storage.getItem.mockClear();

    expect(storage.read())
      .toEqual({ kind: 'UNAVAILABLE' });

    expect(f.storage.getItem).not.toHaveBeenCalled();
  });

  it('blocks retained storage writes after closure', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    const storage = result.runtime.storage;

    result.runtime.close();

    expect(storage.write({})).toBe('UNAVAILABLE');
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });


  it('rejects a missing browser environment', () => {
    expect(
      createBrowserAuthRuntime(null, vi.fn()),
    ).toEqual({ kind: 'UNAVAILABLE' });
  });

  it('rejects an insecure browser context', () => {
    const f = fixture();
    f.environment.isSecureContext = false;

    expect(f.create().kind).toBe('UNAVAILABLE');
    expect(f.channelNames).toEqual([]);
  });

  it.each([
    'navigator',
    'localStorage',
    'crypto',
    'BroadcastChannel',
    'addEventListener',
    'removeEventListener',
  ])('rejects missing %s', key => {
    const f = fixture();

    Reflect.deleteProperty(f.environment, key);

    expect(f.create().kind).toBe('UNAVAILABLE');
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });

  it('rejects unavailable storage reads', () => {
    const f = fixture();

    f.storage.getItem.mockImplementation(() => {
      throw new Error('Storage blocked');
    });

    expect(f.create().kind).toBe('UNAVAILABLE');
    expect(f.channelNames).toEqual([]);
  });

  it('handles a throwing capability getter', () => {
    const f = fixture();

    Object.defineProperty(f.environment, 'localStorage', {
      get() {
        throw new Error('Unavailable');
      },
    });

    expect(f.create().kind).toBe('UNAVAILABLE');
  });

  it('constructs primitives without writes or authentication', () => {
    const f = fixture();
    const result = f.create();

    expect(result.kind).toBe('AVAILABLE');

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    expect(f.channelNames).toEqual([
      BROWSER_AUTH_CHANNEL_NAME,
    ]);

    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.changed).not.toHaveBeenCalled();
    expect(f.postMessage).not.toHaveBeenCalled();
    expect(f.environment.navigator.locks.request)
      .not.toHaveBeenCalled();

    expect(result.runtime.newRequestId()).toBe(REQUEST_ID);
    expect(Object.isFrozen(result.runtime)).toBe(true);

    result.runtime.close();
  });

  it('preserves malformed metadata for later recovery', () => {
    const f = fixture();

    Reflect.set(f.storage, 'getItem', vi.fn(() => '{bad'));

    const result = f.create();

    expect(result.kind).toBe('AVAILABLE');

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    expect(result.runtime.storage.read().kind).toBe('INVALID');
    expect(f.storage.setItem).not.toHaveBeenCalled();

    result.runtime.close();
  });

  it('accepts only relevant storage invalidation hints', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    const listener = f.environment.addEventListener
      .mock.calls[0][1] as (event: unknown) => void;

    listener({
      storageArea: {},
      key: BROWSER_COORDINATION_STORAGE_KEY,
    });

    listener({
      storageArea: f.storage,
      key: 'unrelated',
    });

    expect(f.changed).not.toHaveBeenCalled();

    listener({
      storageArea: f.storage,
      key: BROWSER_COORDINATION_STORAGE_KEY,
    });

    listener({
      storageArea: f.storage,
      key: null,
    });

    expect(f.changed).toHaveBeenCalledTimes(2);
    expect(f.storage.setItem).not.toHaveBeenCalled();

    result.runtime.close();

    listener({
      storageArea: f.storage,
      key: BROWSER_COORDINATION_STORAGE_KEY,
    });

    expect(f.changed).toHaveBeenCalledTimes(2);
  });

  it('treats channel messages only as invalidation hints', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    const listener = f.channelAdd.mock.calls[0][1] as
      (event: unknown) => void;

    listener({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
        credential: 'unexpected',
      },
    });

    expect(f.changed).not.toHaveBeenCalled();

    listener({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
      },
    });

    expect(f.changed).toHaveBeenCalledTimes(1);
    expect(f.storage.setItem).not.toHaveBeenCalled();

    result.runtime.close();
  });

  it('closes partially initialized channels', () => {
    const f = fixture();

    f.channelAdd.mockImplementation(() => {
      throw new Error('Subscription failed');
    });

    expect(f.create().kind).toBe('UNAVAILABLE');
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it('cleans up after storage subscription failure', () => {
    const f = fixture();

    f.environment.addEventListener.mockImplementation(() => {
      throw new Error('Subscription failed');
    });

    expect(f.create().kind).toBe('UNAVAILABLE');
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.environment.removeEventListener)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects malformed generated request IDs', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    f.environment.crypto.randomUUID.mockReturnValue('invalid');

    expect(() => result.runtime.newRequestId()).toThrow();

    result.runtime.close();
  });

  it('closes idempotently and disables further publication', () => {
    const f = fixture();
    const result = f.create();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Expected runtime');
    }

    result.runtime.close();
    result.runtime.close();

    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.environment.removeEventListener)
      .toHaveBeenCalledTimes(1);

    expect(result.runtime.notification.publish()).toBe(false);
    expect(() => result.runtime.newRequestId()).toThrow();
  });
});

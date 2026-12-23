import {
  DOCUMENT,
  PLATFORM_ID,
} from '@angular/core';

import {
  TestBed,
} from '@angular/core/testing';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BrowserAuthRuntimeService,
} from './browser-auth-runtime.service';

function fixture(platform = 'browser') {
  const listeners = new Map<
    string,
    (event: unknown) => void
  >();

  const channelListeners = new Map<
    string,
    (event: unknown) => void
  >();

  const channelClose = vi.fn();
  const postMessage = vi.fn();
  const channelCreated = vi.fn();

  const storage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  };

  class Channel {
    constructor(name: string) {
      channelCreated(name);
    }

    close = channelClose;
    postMessage = postMessage;

    addEventListener(
      type: string,
      listener: (event: unknown) => void,
    ): void {
      channelListeners.set(type, listener);
    }

    removeEventListener(type: string): void {
      channelListeners.delete(type);
    }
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
      randomUUID: vi.fn(
        () => '12345678-1234-4234-8234-123456789abc',
      ),
    },
    BroadcastChannel: Channel,
    addEventListener: vi.fn((
      type: string,
      listener: (event: unknown) => void,
    ) => {
      listeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      listeners.delete(type);
    }),
  };

  const document = {
    defaultView: environment,
  };

  TestBed.configureTestingModule({
    providers: [
      {
        provide: DOCUMENT,
        useValue: document,
      },
      {
        provide: PLATFORM_ID,
        useValue: platform,
      },
    ],
  });

  const service = TestBed.inject(
    BrowserAuthRuntimeService,
  );

  const notify = () => {
    channelListeners.get('message')?.({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
      },
    });
  };

  return {
    service,
    environment,
    document,
    storage,
    listeners,
    channelListeners,
    channelClose,
    channelCreated,
    postMessage,
    notify,
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
});

describe('Angular browser authentication runtime', () => {
  it('does not initialize during injection', () => {
    const f = fixture();

    expect(f.channelCreated).not.toHaveBeenCalled();
    expect(f.storage.getItem).not.toHaveBeenCalled();
    expect(f.service.invalidationRevision()).toBe(0n);
    expect(f.service.isCurrent(0n)).toBe(false);
  });

  it('initializes exactly one runtime', () => {
    const f = fixture();

    const first = f.service.initialize();
    const second = f.service.initialize();

    expect(first.kind).toBe('AVAILABLE');
    expect(second).toBe(first);
    expect(f.channelCreated).toHaveBeenCalledTimes(1);
    expect(f.service.isCurrent(0n)).toBe(true);
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });

  it('rejects server-side execution', () => {
    const f = fixture('server');

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');

    expect(f.channelCreated).not.toHaveBeenCalled();
    expect(f.service.isCurrent(0n)).toBe(false);
  });

  it('fails closed for insecure environments', () => {
    const f = fixture();

    f.environment.isSecureContext = false;

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');

    f.environment.isSecureContext = true;

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');

    expect(f.channelCreated).not.toHaveBeenCalled();
  });

  it('handles inaccessible browser capabilities', () => {
    const f = fixture();

    Object.defineProperty(f.document, 'defaultView', {
      get() {
        throw new Error('Unavailable');
      },
    });

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');

    expect(f.service.isCurrent(0n)).toBe(false);
  });

  it('invalidates previous assumptions on notifications', () => {
    const f = fixture();

    f.service.initialize();

    expect(f.service.isCurrent(0n)).toBe(true);

    f.notify();

    expect(f.service.invalidationRevision()).toBe(1n);
    expect(f.service.isCurrent(0n)).toBe(false);
    expect(f.service.isCurrent(1n)).toBe(true);

    f.notify();

    expect(f.service.invalidationRevision()).toBe(2n);
    expect(f.service.isCurrent(1n)).toBe(false);
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.postMessage).not.toHaveBeenCalled();
  });

  it('ignores malformed notification payloads', () => {
    const f = fixture();

    f.service.initialize();

    f.channelListeners.get('message')?.({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
        accessToken: 'unexpected',
      },
    });

    expect(f.service.invalidationRevision()).toBe(0n);
  });

  it('invalidates assumptions on storage clearing', () => {
    const f = fixture();

    f.service.initialize();

    f.listeners.get('storage')?.({
      storageArea: f.storage,
      key: null,
    });

    expect(f.service.invalidationRevision()).toBe(1n);
    expect(f.service.isCurrent(0n)).toBe(false);
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });

  it('closes permanently and invalidates old revisions', () => {
    const f = fixture();

    f.service.initialize();
    f.service.close();
    f.service.close();

    expect(f.channelClose).toHaveBeenCalledTimes(1);
    expect(f.service.invalidationRevision()).toBe(1n);
    expect(f.service.isCurrent(0n)).toBe(false);
    expect(f.service.isCurrent(1n)).toBe(false);

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');
  });

  it('prevents initialization after early closure', () => {
    const f = fixture();

    f.service.close();

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');

    expect(f.channelCreated).not.toHaveBeenCalled();
  });

  it('ignores previously captured notification callbacks after closure', () => {
    const f = fixture();

    f.service.initialize();

    const listener = f.channelListeners.get('message');

    f.service.close();

    listener?.({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
      },
    });

    expect(f.service.invalidationRevision()).toBe(1n);
  });

  it('cleans up automatically on Angular destruction', () => {
    const f = fixture();

    f.service.initialize();

    TestBed.resetTestingModule();

    expect(f.channelClose).toHaveBeenCalledTimes(1);
    expect(f.service.isCurrent(0n)).toBe(false);

    expect(f.service.initialize().kind)
      .toBe('UNAVAILABLE');
  });
});

import { DOCUMENT, PLATFORM_ID, inject } from '@angular/core';

import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserAuthRuntimeService } from './browser-auth-runtime.service';

import { BrowserAuthCoordinationService } from './browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from './coordinated-auth-startup.service';

import { BROWSER_COORDINATION_STORAGE_KEY } from './browser-coordination-storage';

const readiness = 'LOGOUT_OPERATION_RECOVERY_REQUIRED';

function fixture() {
  const listeners = new Map<string, (event: unknown) => void>();

  const channelListeners = new Map<string, (event: unknown) => void>();

  const storage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  };

  class Channel {
    postMessage = vi.fn();
    close = vi.fn();

    addEventListener(type: string, listener: (event: unknown) => void): void {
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
      randomUUID: () => '11111111-1111-4111-8111-111111111111',
    },
    BroadcastChannel: Channel,
    addEventListener(type: string, listener: (event: unknown) => void): void {
      listeners.set(type, listener);
    },
    removeEventListener(type: string): void {
      listeners.delete(type);
    },
  };

  const inspectStartup = vi.fn(async (): Promise<unknown> => ({
    kind: 'COMPLETED',
    value: readiness,
  }));

  const inspectCoordinatedLogout = vi.fn();
  const acknowledgeReloadedCoordinatedLogout = vi.fn();
  const executeCoordinatedLogout = vi.fn();

  TestBed.configureTestingModule({
    providers: [
      {
        provide: DOCUMENT,
        useValue: {
          defaultView: environment,
        },
      },
      {
        provide: PLATFORM_ID,
        useValue: 'browser',
      },
      {
        provide: BrowserAuthCoordinationService,
        useFactory: () => {
          const runtime = inject(BrowserAuthRuntimeService);

          return {
            isAvailable: () => runtime.initialize().kind === 'AVAILABLE',

            isCurrent: (revision: bigint) => runtime.isCurrent(revision),

            invalidationRevision: runtime.invalidationRevision,

            inspectStartup,
            inspectCoordinatedLogout,
            acknowledgeReloadedCoordinatedLogout,
            executeCoordinatedLogout,
          };
        },
      },
    ],
  });

  const service = TestBed.inject(CoordinatedAuthStartupService);

  const runtime = TestBed.inject(BrowserAuthRuntimeService);

  const notify = () => {
    channelListeners.get('message')?.({
      data: {
        version: 1,
        type: 'AUTH_METADATA_CHANGED',
      },
    });
  };

  const storageChanged = (
    key: string | null = BROWSER_COORDINATION_STORAGE_KEY,
    storageArea: unknown = storage,
  ) => {
    listeners.get('storage')?.({
      storageArea,
      key,
    });
  };

  const verifyReadOnly = () => {
    expect(storage.setItem).not.toHaveBeenCalled();

    expect(inspectCoordinatedLogout).not.toHaveBeenCalled();

    expect(acknowledgeReloadedCoordinatedLogout).not.toHaveBeenCalled();

    expect(executeCoordinatedLogout).not.toHaveBeenCalled();
  };

  return {
    service,
    runtime,
    inspectStartup,
    notify,
    storageChanged,
    channelListeners,
    verifyReadOnly,
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Cross-tab startup readiness integration', () => {
  it('invalidates readiness on a runtime broadcast', async () => {
    const f = fixture();

    expect(await f.service.initialize()).toBe(readiness);

    f.notify();

    expect(f.runtime.invalidationRevision()).toBe(1n);
    expect(f.service.result()).toBe('SUPERSEDED');

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    f.verifyReadOnly();
  });

  it('invalidates readiness on shared storage changes', async () => {
    const f = fixture();

    await f.service.initialize();

    f.storageChanged();

    expect(f.service.result()).toBe('SUPERSEDED');

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    f.verifyReadOnly();
  });

  it('does not interpret storage clearing as logout confirmation', async () => {
    const f = fixture();

    await f.service.initialize();

    f.storageChanged(null);

    expect(f.service.result()).toBe('SUPERSEDED');

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    f.verifyReadOnly();
  });

  it('ignores unrelated storage keys', async () => {
    const f = fixture();

    await f.service.initialize();

    f.storageChanged('unrelated-preference');

    expect(f.service.result()).toBe(readiness);

    expect(f.runtime.invalidationRevision()).toBe(0n);

    f.verifyReadOnly();
  });

  it('ignores unrelated storage areas', async () => {
    const f = fixture();

    await f.service.initialize();

    f.storageChanged(BROWSER_COORDINATION_STORAGE_KEY, {});

    expect(f.service.result()).toBe(readiness);

    f.verifyReadOnly();
  });

  it('rejects fabricated logout notification payloads', async () => {
    const f = fixture();

    await f.service.initialize();

    f.channelListeners.get('message')?.({
      data: {
        version: 1,
        type: 'LOGOUT_COMMITTED',
        sessionId: 'untrusted-session',
      },
    });

    expect(f.runtime.invalidationRevision()).toBe(0n);

    expect(f.service.result()).toBe(readiness);

    f.verifyReadOnly();
  });

  it('supports explicitly requested fresh inspection', async () => {
    const f = fixture();

    await f.service.initialize();

    f.notify();

    f.inspectStartup.mockResolvedValueOnce({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(await f.service.reinspect()).toBe('CONTEXT_AVAILABLE');

    expect(f.service.result()).toBe('CONTEXT_AVAILABLE');

    expect(f.inspectStartup).toHaveBeenCalledTimes(2);

    f.verifyReadOnly();
  });

  it('shares concurrent explicit reinspections', async () => {
    const f = fixture();

    await f.service.initialize();

    f.notify();

    const first = f.service.reinspect();
    const second = f.service.reinspect();

    expect(first).toBe(second);

    await first;

    expect(f.inspectStartup).toHaveBeenCalledTimes(2);

    f.verifyReadOnly();
  });

  it('rejects invalidation during fresh inspection', async () => {
    const f = fixture();

    await f.service.initialize();

    f.inspectStartup.mockImplementationOnce(async () => {
      f.notify();

      return {
        kind: 'COMPLETED',
        value: 'CONTEXT_AVAILABLE',
      };
    });

    expect(await f.service.reinspect()).toBe('SUPERSEDED');

    expect(f.service.result()).toBe('SUPERSEDED');

    f.verifyReadOnly();
  });

  it('invalidates cached readiness on runtime closure', async () => {
    const f = fixture();

    await f.service.initialize();

    f.runtime.close();

    expect(f.service.result()).toBe('SUPERSEDED');

    expect(await f.service.reinspect()).toBe('UNAVAILABLE');

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    f.verifyReadOnly();
  });

  it('preserves the one-shot startup promise', async () => {
    const f = fixture();

    const initial = f.service.initialize();

    await initial;

    f.notify();

    expect(f.service.initialize()).toBe(initial);

    expect(f.service.result()).toBe('SUPERSEDED');

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    f.verifyReadOnly();
  });

  it('does not automatically retry failed reinspection', async () => {
    const f = fixture();

    await f.service.initialize();

    f.notify();

    f.inspectStartup.mockRejectedValueOnce(new Error('Inspection unavailable'));

    expect(await f.service.reinspect()).toBe('UNCONFIRMED');

    expect(f.inspectStartup).toHaveBeenCalledTimes(2);

    f.verifyReadOnly();
  });
});

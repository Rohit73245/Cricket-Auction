import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';

import {
  BrowserAuthLock,
  BROWSER_AUTH_LOCK_NAME,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
  BROWSER_COORDINATION_STORAGE_KEY,
} from './browser-coordination-storage';

import {
  BrowserContextInitialization,
} from './browser-context-initialization';

import {
  createPreparedContextMetadata,
  confirmContextMetadata,
} from './browser-metadata-transition.policy';

const preparedResponse = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '0',
  expiresAt: '2027-01-01T00:00:00.000Z',
};

const confirmedResponse = {
  ...preparedResponse,
  contextRevision: '1',
};

const prepared = createPreparedContextMetadata(
  preparedResponse,
);

const active = confirmContextMetadata(
  prepared,
  confirmedResponse,
);

function fixture(initial: string | null = null) {
  let raw = initial;

  const adapter = {
    getItem: vi.fn(() => raw),
    setItem: vi.fn((_key: string, value: string) => {
      raw = value;
    }),
  };

  const storage = new BrowserCoordinationStorage(adapter);

  const locks = {
    request: vi.fn(async (
      _name: string,
      _options: LockOptions,
      callback: (lock: Lock | null) => Promise<unknown>,
    ) => callback({
      name: BROWSER_AUTH_LOCK_NAME,
      mode: 'exclusive',
    } as Lock)),
  };

  const lock = new BrowserAuthLock(
    locks as unknown as LockManager,
  );

  const api = {
    prepareContext: vi.fn(() => of(preparedResponse)),
    confirmContext: vi.fn(
      (_slot: string) => of(confirmedResponse),
    ),
  };

  const notification = {
    publish: vi.fn(() => true),
  };

  const service = new BrowserContextInitialization(
    lock,
    storage,
    notification,
    api,
    () => Date.parse('2026-12-15T00:00:00.000Z'),
  );

  return {
    adapter,
    storage,
    locks,
    api,
    notification,
    service,
  };
}

describe('browser context initialization', () => {
  it('persists preparation before confirmation', async () => {
    const f = fixture();

    f.api.confirmContext.mockImplementation(() => {
      expect(f.storage.read()).toEqual({
        kind: 'AVAILABLE',
        metadata: prepared,
      });

      return of(confirmedResponse);
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: active,
      },
    });

    expect(f.api.prepareContext).toHaveBeenCalledTimes(1);

    expect(f.api.confirmContext)
      .toHaveBeenCalledExactlyOnceWith(prepared.context.slot);

    expect(f.adapter.setItem).toHaveBeenCalledTimes(2);

    expect(f.notification.publish).toHaveBeenCalledTimes(2);

    expect(f.adapter.setItem).toHaveBeenLastCalledWith(
      BROWSER_COORDINATION_STORAGE_KEY,
      JSON.stringify(active),
    );
  });

  it('reuses active references without another preparation', async () => {
    const f = fixture(JSON.stringify(active));

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: active,
      },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.api.confirmContext).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('resumes a persisted prepared context after interruption', async () => {
    const f = fixture(JSON.stringify(prepared));

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: active,
      },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.api.confirmContext).toHaveBeenCalledTimes(1);
  });

  it('preserves preparation after a lost confirmation response', async () => {
    const f = fixture();

    f.api.confirmContext.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.initialize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: prepared,
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'CONTEXT_AVAILABLE',
        metadata: active,
      },
    });

    expect(f.api.prepareContext).toHaveBeenCalledTimes(1);
    expect(f.api.confirmContext).toHaveBeenCalledTimes(2);
  });

  it('does not automatically repeat uncertain preparation', async () => {
    const f = fixture();

    f.api.prepareContext.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.service.initialize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.prepareContext).toHaveBeenCalledTimes(1);
  });

  it('does not confirm after an unconfirmed storage write', async () => {
    const f = fixture();

    f.adapter.setItem.mockImplementation(() => {
      throw new Error('Storage failure');
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.confirmContext).not.toHaveBeenCalled();
  });

  it('preserves invalid stored metadata', async () => {
    const f = fixture('invalid');

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks initialization when storage is unavailable', async () => {
    const f = fixture();

    f.adapter.getItem.mockImplementation(() => {
      throw new Error('Storage unavailable');
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
  });

  it('preserves unresolved operation metadata', async () => {
    const metadata = {
      ...active,
      operation: {
        id: '11111111-1111-4111-8111-111111111111',
        kind: 'EMAIL_LOGIN',
        slot: 'b'.repeat(64),
        expiresAt: '2026-12-16T00:00:00.000Z',
      },
    };

    const f = fixture(JSON.stringify(metadata));

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects expired context references without replacement', async () => {
    const f = fixture(JSON.stringify({
      ...active,
      context: {
        ...active.context,
        expiresAt: '2026-12-15T00:00:00.000Z',
      },
    }));

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('rejects substituted confirmation metadata', async () => {
    const f = fixture(JSON.stringify(prepared));

    f.api.confirmContext.mockReturnValueOnce(of({
      ...confirmedResponse,
      contextSlot: 'c'.repeat(64),
    }));

    expect(await f.service.initialize()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite changed metadata during confirmation', async () => {
    const f = fixture(JSON.stringify(prepared));

    f.api.confirmContext.mockImplementation(() => {
      f.storage.write(active);
      return of(confirmedResponse);
    });

    expect(await f.service.initialize()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'RECOVERY_REQUIRED' },
    });

    expect(f.adapter.setItem).toHaveBeenCalledTimes(1);
  });

  it('does not perform server requests during lock contention', async () => {
    const f = fixture();

    f.locks.request.mockImplementationOnce(
      async (_name, _options, callback) => callback(null),
    );

    expect(await f.service.initialize()).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.prepareContext).not.toHaveBeenCalled();
    expect(f.api.confirmContext).not.toHaveBeenCalled();
  });
});

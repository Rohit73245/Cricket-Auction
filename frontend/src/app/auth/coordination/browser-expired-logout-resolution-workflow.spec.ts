import { describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

import {
  BrowserAuthLock,
  BROWSER_AUTH_LOCK_NAME,
} from './browser-auth-lock';

import {
  BrowserLogoutReloadAcknowledgement,
} from './browser-logout-reload-acknowledgement';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  BrowserRevocationRestriction,
} from './browser-revocation-restriction.service';

import {
  parseBrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

const now = Date.parse('2026-12-23T05:00:00.000Z');

const id = '12345678-1234-4234-8234-123456789abc';

const original = parseBrowserLogoutMetadata({
  version: 2,
  context: {
    slot: 'a'.repeat(64),
    revision: '4',
    expiresAt: '2027-01-20T11:47:26.000Z',
  },
  operation: {
    id,
    kind: 'SESSION_LOGOUT',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-22T12:08:32.000Z',
  },
  preparation: null,
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-20T11:47:26.000Z',
  },
});

const receipt = {
  operationId: id,
  contextRevision: '5',
};

const success = {
  kind: 'COMPLETED',
  value: {
    kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT',
    operationId: id,
    originalRevision: '4',
    contextRevision: '5',
  },
};

const unconfirmed = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

function setup(options: { own?: boolean; busy?: boolean } = {}) {
  let raw = JSON.stringify(original);
  let generation = 1;
  let active = false;
  let current = true;
  let held = false;
  let clock = now;

  const request = vi.fn(async (
    _name: string,
    _options: unknown,
    callback: (lock: Lock | null) => Promise<unknown>,
  ) => {
    if (options.busy) {
      return callback(null);
    }

    held = true;

    try {
      return await callback({
        name: BROWSER_AUTH_LOCK_NAME,
        mode: 'exclusive',
      });
    } finally {
      held = false;
    }
  });

  const lock = new BrowserAuthLock(
    { request } as unknown as LockManager,
  );

  const getItem = vi.fn((_key: string) => raw);

  const setItem = vi.fn((_key: string, value: string) => {
    expect(held).toBe(true);
    raw = value;
  });

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const restriction = new BrowserRevocationRestriction();

  if (options.own !== false) {
    const inspection = restriction.beginStartupInspection(
      () => 1n,
    );

    expect(
      restriction.observeReconstructedLogout(
        inspection,
        original,
      ),
    ).toBe(true);

    expect(
      restriction.confirmStartupInspection(inspection),
    ).toBe(true);
  }

  const resolveExpiredLogout = vi.fn((
    _reference: unknown,
    _slot: string,
    _operationId: string,
  ) => {
    expect(held).toBe(true);
    return of(receipt);
  });

  const acknowledgeLogout = vi.fn(() => {
    throw new Error('Normal acknowledgement prohibited.');
  });

  const recoverReloadedLogout = vi.fn(() => {
    throw new Error('Normal recovery prohibited.');
  });

  const service = new BrowserLogoutReloadAcknowledgement(
    lock,
    storage,
    {
      acknowledgeLogout,
      recoverReloadedLogout,
      resolveExpiredLogout,
    },
    () => clock,
    restriction,
  );

  const state = {
    status: () => active ? 'AUTHENTICATED' : 'ANONYMOUS',
    account: () => active ? { id } : null,
    getGeneration: () => generation,
    getSessionLifecycleId: () => active ? 1 : null,
    getServerSessionId: () => active ? id : null,
    getAccessToken: () => null,
    getAccessTokenForLogout: () => null,
  };

  return {
    service,
    state,
    storage,
    restriction,
    getItem,
    setItem,
    resolveExpiredLogout,
    acknowledgeLogout,
    recoverReloadedLogout,
    raw: () => raw,
    replace: (value: unknown) => {
      raw = JSON.stringify(value);
    },
    supersede: () => {
      generation++;
    },
    authenticate: () => {
      active = true;
    },
    invalidate: () => {
      current = false;
    },
    setClock: (value: number) => {
      clock = value;
    },
    run: (
      operationId = id,
      revision = '4',
    ) => service.resolveExpired(
      state,
      operationId,
      revision,
      () => current,
    ),
  };
}

describe('restricted expired logout resolution workflow', () => {
  it('discovers exact expired metadata without network or mutation', async () => {
    const f = setup();

    expect(await f.service.inspectExpired()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED',
        operationId: id,
        originalRevision: '4',
        contextRevision: '4',
      },
    });

    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('resolves only the original exact anonymous logout', async () => {
    const f = setup();

    expect(await f.run()).toEqual(success);

    expect(f.resolveExpiredLogout).toHaveBeenCalledExactlyOnceWith(
      {
        contextSlot: original.context.slot,
        contextRevision: '4',
        operationSlot: 'b'.repeat(64),
      },
      original.refresh.slot,
      id,
    );

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.recoverReloadedLogout).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(false);

    expect(f.storage.read()).toMatchObject({
      kind: 'AVAILABLE',
      metadata: {
        context: { revision: '5' },
        operation: null,
        preparation: null,
        refresh: null,
      },
    });
  });

  it('rejects authenticated local state', async () => {
    const f = setup();
    f.authenticate();

    expect(await f.run()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NOT_ELIGIBLE' },
    });

    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects missing reconstructed ownership', async () => {
    const f = setup({ own: false });

    expect(await f.run()).toEqual(unconfirmed);

    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves independent recovery ownership', async () => {
    const f = setup();

    const owner = f.restriction.claim({
      kind: 'RECONCILIATION',
      generation: 1,
      lifecycleId: 1,
      userId: id,
      sessionId: id,
      contextSlot: original.context.slot,
      originalRevision: '4',
      requestId: null,
    });

    expect(owner).not.toBeNull();
    expect(await f.run()).toEqual(unconfirmed);
    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('rejects an incorrect operation identifier', async () => {
    const f = setup();

    expect(await f.run(
      '87654321-1234-4234-8234-123456789abc',
    )).toEqual(unconfirmed);

    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
  });

  it('rejects a mismatched original revision', async () => {
    const f = setup();

    expect(await f.run(id, '5')).toEqual(unconfirmed);
    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
  });

  it('rejects a logout that has not expired', async () => {
    const f = setup();

    f.setClock(
      Date.parse('2026-12-22T12:08:32.000Z') - 1,
    );

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
  });

  it('rejects an expired context', async () => {
    const f = setup();

    f.setClock(Date.parse(original.context.expiresAt));

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
  });

  it('preserves the restriction when the lock is busy', async () => {
    const f = setup({ busy: true });

    expect(await f.run()).toEqual({ kind: 'BUSY' });
    expect(f.resolveExpiredLogout).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('rejects a mismatched backend revision receipt', async () => {
    const f = setup();

    f.resolveExpiredLogout.mockReturnValue(
      of({ ...receipt, contextRevision: '6' }),
    );

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('preserves newer persisted metadata after the response', async () => {
    const f = setup();

    const newer = {
      ...original,
      context: {
        ...original.context,
        revision: '6',
      },
    };

    f.resolveExpiredLogout.mockImplementation(() => {
      f.replace(newer);
      return of(receipt);
    });

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.raw()).toBe(JSON.stringify(newer));
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects a superseded local generation after the response', async () => {
    const f = setup();

    f.resolveExpiredLogout.mockImplementation(() => {
      f.supersede();
      return of(receipt);
    });

    expect(await f.run()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('rejects runtime invalidation after the response', async () => {
    const f = setup();

    f.resolveExpiredLogout.mockImplementation(() => {
      f.invalidate();
      return of(receipt);
    });

    expect(await f.run()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('retries a failed persistence write without another request', async () => {
    const f = setup();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('write failed');
    });

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.restriction.required()).toBe(true);

    expect(await f.run()).toEqual(success);

    expect(f.resolveExpiredLogout).toHaveBeenCalledTimes(1);
    expect(f.restriction.required()).toBe(false);
  });

  it('recovers an apparently failed write that actually persisted', async () => {
    const f = setup();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.replace(JSON.parse(value));
      throw new Error('uncertain persistence');
    });

    expect(await f.run()).toEqual(unconfirmed);
    expect(f.restriction.required()).toBe(true);

    expect(await f.service.inspectExpired()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED',
        operationId: id,
      },
    });

    expect(await f.run()).toEqual(success);

    expect(f.resolveExpiredLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(1);
  });

  it('does not reuse retained proof after generation replacement', async () => {
    const f = setup();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('write failed');
    });

    expect(await f.run()).toEqual(unconfirmed);

    f.supersede();

    expect(await f.run()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.resolveExpiredLogout).toHaveBeenCalledTimes(1);
    expect(f.restriction.required()).toBe(true);
  });

  it('never overwrites newer metadata using retained proof', async () => {
    const f = setup();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('write failed');
    });

    expect(await f.run()).toEqual(unconfirmed);

    const newer = {
      ...original,
      context: {
        ...original.context,
        revision: '6',
      },
    };

    f.replace(newer);

    expect(await f.run()).toEqual(unconfirmed);

    expect(f.raw()).toBe(JSON.stringify(newer));
    expect(f.resolveExpiredLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(1);
    expect(f.restriction.required()).toBe(true);
  });
});

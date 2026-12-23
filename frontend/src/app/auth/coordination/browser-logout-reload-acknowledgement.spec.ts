import { describe, expect, it, vi } from 'vitest';

import { of, throwError, defer } from 'rxjs';

import type { BrowserAuthLock } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import { BrowserLogoutReloadAcknowledgement } from './browser-logout-reload-acknowledgement';

import {
  acceptLogoutPreparationMetadata,
  beginLogoutPreparationMetadata,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const FUTURE = '2026-12-20T12:00:00.000Z';

const requestId = '11111111-1111-4111-8111-111111111111';

const operationId = '22222222-2222-4222-8222-222222222222';

const response = {
  operationId,
  outcome: 'LOGOUT_ACKNOWLEDGED' as const,
  originalRevision: '7',
  contextRevision: '8',
  acknowledgedAt: '2026-12-19T11:55:00.000Z',
};

function fixture() {
  const original = acceptLogoutPreparationMetadata(
    beginLogoutPreparationMetadata(
      parseBrowserCoordinationMetadata({
        version: 2,
        context: {
          slot: 'a'.repeat(64),
          revision: '7',
          expiresAt: FUTURE,
        },
        operation: null,
        preparation: null,
        refresh: {
          slot: 'b'.repeat(64),
          generation: '4',
          expiresAt: FUTURE,
        },
      }),
      requestId,
    ),
    {
      requestId,
      operationId,
      kind: 'SESSION_LOGOUT',
      operationSlot: 'c'.repeat(64),
      expiresAt: FUTURE,
    },
  );

  let raw = JSON.stringify(original);
  let generation = 0;
  let status = 'ANONYMOUS';

  let account: { id: string } | null = null;
  let lifecycle: number | null = null;
  let session: string | null = null;
  let token: string | null = null;
  let logoutToken: string | null = null;

  let busy = false;
  let clock = NOW;

  const getItem = vi.fn(() => raw);

  const setItem = vi.fn((_key: string, value: string) => {
    raw = value;
  });

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const state = {
    status: () => status,
    account: () => account,
    getGeneration: () => generation,
    getSessionLifecycleId: () => lifecycle,
    getServerSessionId: () => session,
    getAccessToken: () => token,
    getAccessTokenForLogout: () => logoutToken,
    finishAsAnonymous: vi.fn(),
  };

  const lock = {
    run: async <T>(callback: () => Promise<T>) =>
      busy
        ? { kind: 'BUSY' as const }
        : {
            kind: 'COMPLETED' as const,
            value: await callback(),
          },
  } as unknown as BrowserAuthLock;

  const acknowledgeLogout = vi.fn(() => of(response));

  const recoverReloadedLogout = vi.fn(() => of({
    operationId,
    contextRevision: '8',
  }));

  const recovery = new BrowserLogoutReloadAcknowledgement(
    lock,
    storage,
    { acknowledgeLogout, recoverReloadedLogout },
    () => clock,
  );

  return {
    recovery,
    state,
    storage,
    original,
    acknowledgeLogout,
    recoverReloadedLogout,
    setItem,
    getItem,
    changeGeneration: () => {
      generation++;
    },
    authenticate: () => {
      generation++;
      status = 'AUTHENTICATED';
      account = { id: 'new-user' };
      lifecycle = 2;
      session = 'new-session';
      token = 'new.access.token';
      logoutToken = token;
    },
    retainToken: () => {
      token = 'old.access.token';
    },
    retainLogoutToken: () => {
      logoutToken = 'old.logout.token';
    },
    makeBusy: () => {
      busy = true;
    },
    expire: () => {
      clock = Date.parse(FUTURE);
    },
    replaceMetadata: (value: unknown) => {
      raw = JSON.stringify(value);
    },
    applyRaw: (value: string) => {
      raw = value;
    },
  };
}

const confirmed = {
  kind: 'COMPLETED',
  value: {
    kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
    operationId,
    originalRevision: '7',
    contextRevision: '8',
  },
};

const unconfirmed = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

const superseded = {
  kind: 'COMPLETED',
  value: { kind: 'SUPERSEDED' },
};

const notEligible = {
  kind: 'COMPLETED',
  value: { kind: 'NOT_ELIGIBLE' },
};

describe('Anonymous reload logout acknowledgement', () => {
  it('acknowledges exact committed logout without reconstructed credentials', async () => {
    const f = fixture();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledWith(
      {
        contextSlot: f.original.context.slot,
        contextRevision: '7',
        operationSlot: f.original.operation!.slot,
      },
      operationId,
    );

    const stored = f.storage.read();

    expect(stored.kind).toBe('AVAILABLE');

    if (stored.kind === 'AVAILABLE') {
      expect(stored.metadata.context.revision).toBe('8');
      expect(stored.metadata.operation).toBeNull();
      expect(stored.metadata.refresh).toBeNull();
    }

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects a newer authenticated application before HTTP', async () => {
    const f = fixture();

    f.authenticate();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(notEligible);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each(['access', 'logout'])(
    'rejects retained %s credentials in an anonymous application',
    async (credential) => {
      const f = fixture();

      if (credential === 'access') {
        f.retainToken();
      } else {
        f.retainLogoutToken();
      }

      expect(await f.recovery.run(f.state, operationId, '7')).toEqual(notEligible);

      expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    },
  );

  it.each(['6', '8', '07'])('rejects substituted revision %s', async (revision) => {
    const f = fixture();

    expect(await f.recovery.run(f.state, operationId, revision)).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it('rejects an unrelated operation identifier', async () => {
    const f = fixture();

    expect(await f.recovery.run(f.state, requestId, '7')).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it('rejects expired operation or context evidence', async () => {
    const f = fixture();

    f.expire();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it('does not acknowledge without the browser lock', async () => {
    const f = fixture();

    f.makeBusy();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual({ kind: 'BUSY' });

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each([401, 403, 409, 429, 503])(
    'does not interpret HTTP %i as acknowledgement',
    async (status) => {
      const f = fixture();

      f.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status })));

      expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

      expect(f.setItem).not.toHaveBeenCalled();

      expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a mismatched authoritative acknowledgement revision', async () => {
    const f = fixture();

    f.acknowledgeLogout.mockReturnValueOnce(
      of({
        ...response,
        contextRevision: '9',
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves a newer session established during acknowledgement', async () => {
    const f = fixture();

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        f.authenticate();
        return of(response);
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(superseded);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.getAccessToken()).toBe('new.access.token');
    expect(f.setItem).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rejects anonymous generation changes across HTTP', async () => {
    const f = fixture();

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        f.changeGeneration();
        return of(response);
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(superseded);

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite a newer durable context', async () => {
    const f = fixture();

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        f.replaceMetadata({
          version: 2,
          context: {
            ...f.original.context,
            revision: '9',
          },
          operation: null,
          preparation: null,
          refresh: null,
        });

        return of(response);
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('recovers a successfully persisted but unconfirmed write', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.applyRaw(value);
      throw new Error('Uncertain write completion');
    });

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(1);
  });

  it('retries only local persistence against the original marker', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Write unavailable');
    });

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(2);
  });

  it('permits explicit backend acknowledgement replay after an uncertain response', async () => {
    const f = fixture();

    f.acknowledgeLogout.mockReturnValueOnce(throwError(() => new Error('Response lost')));

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(2);
    expect(f.setItem).toHaveBeenCalledTimes(1);
  });

  it('cannot reuse a verified receipt to authorize a newer session', async () => {
    const f = fixture();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    f.authenticate();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(notEligible);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });
});

describe('Runtime-fenced reload acknowledgement', () => {
  it('rejects an invalidated runtime before acknowledgement', async () => {
    const f = fixture();

    expect(await f.recovery.run(f.state, operationId, '7', () => false)).toEqual(superseded);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rechecks the runtime after acquiring the shared lock', async () => {
    const f = fixture();

    const runtimeCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);

    expect(await f.recovery.run(f.state, operationId, '7', runtimeCurrent)).toEqual(superseded);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects runtime invalidation during backend acknowledgement', async () => {
    const f = fixture();

    let current = true;

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        current = false;
        return of(response);
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7', () => current)).toEqual(superseded);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('preserves a newer authenticated session during cross-tab invalidation', async () => {
    const f = fixture();

    let current = true;

    f.acknowledgeLogout.mockReturnValueOnce(
      defer(() => {
        f.authenticate();
        current = false;
        return of(response);
      }),
    );

    expect(await f.recovery.run(f.state, operationId, '7', () => current)).toEqual(superseded);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.getAccessToken()).toBe('new.access.token');
    expect(f.setItem).not.toHaveBeenCalled();

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not report completion after invalidation during local persistence', async () => {
    const f = fixture();

    let current = true;

    f.setItem.mockImplementationOnce((_key, value) => {
      f.applyRaw(value);
      current = false;
    });

    expect(await f.recovery.run(f.state, operationId, '7', () => current)).toEqual(superseded);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);

    // An explicit retry at the fresh runtime revision
    // can confirm the exact already persisted snapshot.
    current = true;

    expect(await f.recovery.run(f.state, operationId, '7', () => current)).toEqual(confirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(1);
  });

  it('preserves a newer session established during persistence', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.applyRaw(value);
      f.authenticate();
    });

    expect(await f.recovery.run(f.state, operationId, '7', () => true)).toEqual(superseded);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.getAccessToken()).toBe('new.access.token');

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();

    expect(await f.recovery.run(f.state, operationId, '7', () => true)).toEqual(notEligible);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('does not reuse verified persistence evidence across a newer anonymous generation', async () => {
    const f = fixture();

    expect(await f.recovery.run(f.state, operationId, '7')).toEqual(confirmed);

    f.changeGeneration();

    expect(await f.recovery.run(f.state, operationId, '7', () => true)).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('fails closed when runtime eligibility throws', async () => {
    const f = fixture();

    expect(
      await f.recovery.run(f.state, operationId, '7', () => {
        throw new Error('Runtime unavailable');
      }),
    ).toEqual(superseded);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });
});


describe('Explicit reloaded revoked logout recovery', () => {
  function recover(f: ReturnType<typeof fixture>) {
    return f.recovery.run(
      f.state,
      operationId,
      '7',
      () => true,
      true,
    );
  }

  it('recovers and acknowledges the exact revoked logout', async () => {
    const f = fixture();

    expect(await recover(f)).toEqual(confirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledExactlyOnceWith(
      {
        contextSlot: f.original.context.slot,
        contextRevision: '7',
        operationSlot: f.original.operation!.slot,
      },
      f.original.refresh!.slot,
      operationId,
    );

    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);

    expect(
      f.recoverReloadedLogout.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.acknowledgeLogout.mock.invocationCallOrder[0],
    );

    const stored = f.storage.read();

    expect(stored.kind).toBe('AVAILABLE');

    if (stored.kind === 'AVAILABLE') {
      expect(stored.metadata.context.revision).toBe('8');
      expect(stored.metadata.operation).toBeNull();
      expect(stored.metadata.refresh).toBeNull();
    }

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not execute recovery for ordinary committed acknowledgement', async () => {
    const f = fixture();

    expect(await f.recovery.run(
      f.state,
      operationId,
      '7',
    )).toEqual(confirmed);

    expect(f.recoverReloadedLogout).not.toHaveBeenCalled();
    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('never executes recovery without the shared browser lock', async () => {
    const f = fixture();

    f.makeBusy();

    expect(await recover(f)).toEqual({ kind: 'BUSY' });

    expect(f.recoverReloadedLogout).not.toHaveBeenCalled();
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not execute anonymous recovery against a newer authenticated session', async () => {
    const f = fixture();

    f.authenticate();

    expect(await recover(f)).toEqual(notEligible);

    expect(f.recoverReloadedLogout).not.toHaveBeenCalled();
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects a mismatched committed revision', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(of({
      operationId,
      contextRevision: '9',
    }));

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledTimes(1);
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects a committed receipt for another operation', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(of({
      operationId: requestId,
      contextRevision: '8',
    }));

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledTimes(1);
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not acknowledge rejected backend recovery', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(
      throwError(() => ({ status: 401 })),
    );

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledTimes(1);
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('allows committed acknowledgement after a lost recovery response', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(
      throwError(() => new Error('Response lost')),
    );

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();

    // Simulate subsequent authoritative discovery
    // of an already committed logout.
    expect(await f.recovery.run(
      f.state,
      operationId,
      '7',
    )).toEqual(confirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledTimes(1);
    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('blocks acknowledgement after runtime invalidation during recovery', async () => {
    const f = fixture();

    let current = true;

    f.recoverReloadedLogout.mockReturnValueOnce(defer(() => {
      current = false;

      return of({
        operationId,
        contextRevision: '8',
      });
    }));

    expect(await f.recovery.run(
      f.state,
      operationId,
      '7',
      () => current,
      true,
    )).toEqual(superseded);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('preserves a newer authenticated session established during recovery', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(defer(() => {
      f.authenticate();

      return of({
        operationId,
        contextRevision: '8',
      });
    }));

    expect(await recover(f)).toEqual(superseded);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.state.getAccessToken()).not.toBeNull();
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite durable metadata changed during recovery', async () => {
    const f = fixture();

    f.recoverReloadedLogout.mockReturnValueOnce(defer(() => {
      f.replaceMetadata({
        ...f.original,
        context: {
          ...f.original.context,
          revision: '9',
        },
        operation: null,
        preparation: null,
        refresh: null,
      });

      return of({
        operationId,
        contextRevision: '8',
      });
    }));

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects expired retained refresh metadata', async () => {
    const f = fixture();

    f.replaceMetadata({
      ...f.original,
      refresh: {
        ...f.original.refresh!,
        expiresAt: '2026-12-19T11:59:00.000Z',
      },
    });

    expect(await recover(f)).toEqual(unconfirmed);

    expect(f.recoverReloadedLogout).not.toHaveBeenCalled();
    expect(f.acknowledgeLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('retries verified local persistence without repeating backend recovery', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage temporarily unavailable');
    });

    expect(await recover(f)).toEqual(unconfirmed);
    expect(await recover(f)).toEqual(confirmed);

    expect(f.recoverReloadedLogout).toHaveBeenCalledTimes(1);
    expect(f.acknowledgeLogout).toHaveBeenCalledTimes(1);
    expect(f.setItem).toHaveBeenCalledTimes(2);
  });
});

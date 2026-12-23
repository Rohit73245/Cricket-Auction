import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type { LocalRevocationFinalizationState } from './browser-local-revocation-finalizer';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrowserAuthLock, BROWSER_AUTH_LOCK_NAME } from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
  BROWSER_COORDINATION_STORAGE_KEY,
} from './browser-coordination-storage';

import { BrowserLogoutExecution, type LogoutExecutionState } from './browser-logout-execution';

const CONTEXT = 'a'.repeat(64);
const REFRESH = 'b'.repeat(64);
const OPERATION_SLOT = 'c'.repeat(64);

const REQUEST = '11111111-1111-4111-8111-111111111111';
const OPERATION = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const NEW_SESSION = '44444444-4444-4444-8444-444444444444';

const EVIDENCE = 'synthetic.header.signature';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');

const stable = {
  version: 2 as const,
  context: {
    slot: CONTEXT,
    revision: '7',
    expiresAt: '2027-01-18T12:00:00.000Z',
  },
  refresh: {
    slot: REFRESH,
    generation: '3',
    expiresAt: '2027-01-18T12:00:00.000Z',
  },
  operation: null,
  preparation: null,
};

const preparation = {
  requestId: REQUEST,
  operationId: OPERATION,
  kind: 'SESSION_LOGOUT' as const,
  operationSlot: OPERATION_SLOT,
  expiresAt: '2026-12-20T12:00:00.000Z',
};

function fixture() {
  let raw = JSON.stringify(stable);
  let locked = false;
  let busy = false;
  let generation = 10;
  let lifecycleId = 8;
  let sessionId = SESSION;
  let userId = 'account-one';
  let token: string | null = EVIDENCE;
  let status = 'AUTHENTICATED';

  const calls: string[] = [];

  const getItem = vi.fn(() => raw);
  const setItem = vi.fn((key: string, value: string) => {
    expect(key).toBe(BROWSER_COORDINATION_STORAGE_KEY);
    raw = value;
  });

  const restriction = new BrowserRevocationRestriction();

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const lock = new BrowserAuthLock({
    request: async (
      name: string,
      options: LockOptions,
      callback: (lock: Lock | null) => Promise<unknown>,
    ) => {
      expect(name).toBe(BROWSER_AUTH_LOCK_NAME);
      expect(options).toEqual({
        mode: 'exclusive',
        ifAvailable: true,
      });

      if (busy) {
        return callback(null);
      }

      locked = true;

      try {
        return await callback({
          name,
          mode: 'exclusive',
        });
      } finally {
        locked = false;
      }
    },
  } as unknown as LockManager);

  const finishAsAnonymous = vi.fn((expectedGeneration: number) => {
    if (expectedGeneration !== generation) {
      return false;
    }

    generation += 1;
    status = 'ANONYMOUS';
    token = null;

    return true;
  });

  const state: LogoutExecutionState & LocalRevocationFinalizationState = {
    status: () => status,

    account: () => (status === 'AUTHENTICATED' ? { id: userId } : null),

    getGeneration: () => generation,

    getSessionLifecycleId: () => (status === 'AUTHENTICATED' ? lifecycleId : null),

    getServerSessionId: () => (status === 'AUTHENTICATED' ? sessionId : null),

    getAccessToken: () => (status === 'AUTHENTICATED' ? token : null),

    getAccessTokenForLogout: () => (status === 'AUTHENTICATED' ? token : null),

    finishAsAnonymous,
  };

  const api = {
    prepareLogout: vi.fn(
      (
        reference: {
          contextSlot: string;
          contextRevision: string;
        },
        requestId: string,
      ) => {
        expect(locked).toBe(true);
        expect(reference).toEqual({
          contextSlot: CONTEXT,
          contextRevision: '7',
        });
        expect(requestId).toBe(REQUEST);

        const stored = storage.readLogout();
        expect(stored.kind).toBe('AVAILABLE');

        if (stored.kind === 'AVAILABLE') {
          expect(stored.metadata.preparation?.requestId).toBe(REQUEST);
        }

        calls.push('prepare');
        return of(preparation);
      },
    ),

    confirmLogout: vi.fn(
      (
        reference: {
          contextSlot: string;
          contextRevision: string;
          operationSlot: string;
        },
        operationId: string,
      ) => {
        expect(locked).toBe(true);
        expect(operationId).toBe(OPERATION);
        expect(reference.contextRevision).toBe('7');
        expect(reference.operationSlot).toBe(OPERATION_SLOT);
        calls.push('confirm');

        return of({
          operationId: OPERATION,
          confirmed: true as const,
        });
      },
    ),

    logoutStatus: vi.fn<CoordinatedAuthApiService['logoutStatus']>((reference, operationId) => {
      expect(locked).toBe(true);
      expect(reference.contextSlot).toBe(CONTEXT);
      expect(reference.contextRevision).toBe('7');
      expect(reference.operationSlot).toBe(OPERATION_SLOT);
      expect(operationId).toBe(OPERATION);

      calls.push('status');

      return of({
        operationId: OPERATION,
        outcome: 'PENDING' as const,
        originalRevision: '7',
        contextRevision: '7',
      });
    }),

    acknowledgeLogout: vi.fn<CoordinatedAuthApiService['acknowledgeLogout']>(
      (reference, operationId) => {
        expect(locked).toBe(true);

        expect(reference).toEqual({
          contextSlot: CONTEXT,
          contextRevision: '7',
          operationSlot: OPERATION_SLOT,
        });

        expect(operationId).toBe(OPERATION);

        calls.push('acknowledge');

        return of({
          operationId: OPERATION,
          outcome: 'LOGOUT_ACKNOWLEDGED' as const,
          originalRevision: '7',
          contextRevision: '8',
          acknowledgedAt: '2026-12-19T12:01:00.000Z',
        });
      },
    ),

    executeLogout: vi.fn(
      (
        reference: {
          contextSlot: string;
          contextRevision: string;
          operationSlot: string;
        },
        refreshSlot: string,
        signedEvidence: string,
        operationId: string,
      ) => {
        expect(locked).toBe(true);
        expect(reference).toEqual({
          contextSlot: CONTEXT,
          contextRevision: '7',
          operationSlot: OPERATION_SLOT,
        });
        expect(refreshSlot).toBe(REFRESH);
        expect(signedEvidence).toBe(EVIDENCE);
        expect(operationId).toBe(OPERATION);

        calls.push('execute');

        return of({
          operationId: OPERATION,
          contextRevision: '8',
        });
      },
    ),
  };

  const execution = new BrowserLogoutExecution(
    lock,
    storage,
    api,
    () => REQUEST,
    () => NOW,
    restriction,
  );

  return {
    restart: () =>
      new BrowserLogoutExecution(
        lock,
        storage,
        api,
        () => REQUEST,
        () => NOW,
        restriction,
      ),
    execution,
    state,
    restriction,
    storage,
    api,
    calls,
    getItem,
    setItem,
    raw: () => raw,
    setRaw: (value: string) => {
      raw = value;
    },
    setBusy: () => {
      busy = true;
    },
    setToken: (value: string | null) => {
      token = value;
    },
    finishAsAnonymous,
    establishNewSession: () => {
      generation += 1;
      lifecycleId += 1;
      status = 'AUTHENTICATED';
      sessionId = NEW_SESSION;
      token = 'new.header.signature';
    },
    setAnonymous: () => {
      status = 'ANONYMOUS';
    },
    changeGeneration: () => {
      generation += 1;
    },
    changeLifecycle: () => {
      lifecycleId += 1;
    },
    changeSession: () => {
      sessionId = NEW_SESSION;
    },
    changeAccount: () => {
      userId = 'account-two';
    },
  };
}

describe('lock-held coordinated logout execution', () => {
  it('prepares, confirms and executes under the existing lock', async () => {
    const f = fixture();

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_COMMITTED',
        operationId: OPERATION,
        originalRevision: '7',
        contextRevision: '8',
      },
    });

    expect(f.calls).toEqual(['prepare', 'confirm', 'execute']);

    const stored = f.storage.readLogout();

    expect(stored.kind).toBe('AVAILABLE');

    if (stored.kind === 'AVAILABLE') {
      expect(stored.metadata.context.revision).toBe('7');
      expect(stored.metadata.operation?.id).toBe(OPERATION);
      expect(stored.metadata.refresh).toEqual(stable.refresh);
    }

    expect(f.raw()).not.toContain(EVIDENCE);
    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it('rejects ordinary storage writes while logout is retained', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    const original = f.raw();

    expect(f.storage.read().kind).toBe('INVALID');
    expect(f.storage.write(stable)).toBe('INVALID');
    expect(f.raw()).toBe(original);
  });

  it('does not overwrite a changed stable snapshot', () => {
    const f = fixture();

    f.setRaw(
      JSON.stringify({
        ...stable,
        context: { ...stable.context, revision: '8' },
      }),
    );

    expect(f.storage.beginLogout(stable, REQUEST)).toBe('UNCONFIRMED');

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite an existing logout marker', () => {
    const f = fixture();

    expect(f.storage.beginLogout(stable, REQUEST)).toBe('SAVED');

    const retained = f.raw();

    expect(f.storage.beginLogout(stable, REQUEST)).toBe('UNCONFIRMED');

    expect(f.raw()).toBe(retained);
  });

  it('rejects attachment against a different request identity', () => {
    const f = fixture();

    expect(f.storage.beginLogout(stable, REQUEST)).toBe('SAVED');

    const current = f.storage.readLogout();

    expect(current.kind).toBe('AVAILABLE');

    if (current.kind !== 'AVAILABLE') {
      throw new Error('Missing marker');
    }

    expect(
      f.storage.attachLogout(current.metadata, {
        ...preparation,
        requestId: NEW_SESSION,
      }),
    ).toBe('INVALID');
  });

  it('does not send requests without the lock', async () => {
    const f = fixture();
    f.setBusy();

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.prepareLogout).not.toHaveBeenCalled();
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not send requests for an anonymous application', async () => {
    const f = fixture();
    f.setAnonymous();

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NOT_ELIGIBLE' },
    });

    expect(f.api.prepareLogout).not.toHaveBeenCalled();
  });

  it.each([null, '', 'invalid'])(
    'rejects missing or malformed signed evidence %#',
    async (token) => {
      const f = fixture();

      f.setToken(token);

      expect(await f.execution.run(f.state)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'NOT_ELIGIBLE' },
      });

      expect(f.api.prepareLogout).not.toHaveBeenCalled();
    },
  );

  it('does not execute with expired refresh metadata', async () => {
    const f = fixture();

    f.setRaw(
      JSON.stringify({
        ...stable,
        refresh: {
          ...stable.refresh,
          expiresAt: '2026-12-18T12:00:00.000Z',
        },
      }),
    );

    await f.execution.run(f.state);

    expect(f.api.prepareLogout).not.toHaveBeenCalled();
  });

  it('does not execute with expired browser context metadata', async () => {
    const f = fixture();

    f.setRaw(
      JSON.stringify({
        ...stable,
        context: {
          ...stable.context,
          expiresAt: '2026-12-18T12:00:00.000Z',
        },
      }),
    );

    await f.execution.run(f.state);

    expect(f.api.prepareLogout).not.toHaveBeenCalled();
  });

  it('retains the request marker after preparation failure', async () => {
    const f = fixture();

    f.api.prepareLogout.mockReturnValueOnce(throwError(() => new Error('Unconfirmed preparation')));

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'UNCONFIRMED' },
    });

    const result = f.storage.readLogout();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Missing preparation marker');
    }

    expect(result.metadata.preparation?.requestId).toBe(REQUEST);
    expect(f.api.prepareLogout).toHaveBeenCalledTimes(1);
    expect(f.api.confirmLogout).not.toHaveBeenCalled();
    expect(f.api.executeLogout).not.toHaveBeenCalled();
  });

  it('retains the operation after confirmation failure', async () => {
    const f = fixture();

    f.api.confirmLogout.mockReturnValueOnce(
      throwError(() => new Error('Unconfirmed confirmation')),
    );

    await f.execution.run(f.state);

    const result = f.storage.readLogout();

    if (result.kind !== 'AVAILABLE') {
      throw new Error('Missing operation marker');
    }

    expect(result.metadata.operation?.id).toBe(OPERATION);
    expect(f.api.executeLogout).not.toHaveBeenCalled();
  });

  it.each([401, 403, 409, 429, 503])(
    'retains the original snapshot after execution HTTP %i',
    async (status) => {
      const f = fixture();

      f.api.executeLogout.mockReturnValueOnce(throwError(() => ({ status })));

      expect(await f.execution.run(f.state)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'UNCONFIRMED' },
      });

      const result = f.storage.readLogout();

      if (result.kind !== 'AVAILABLE') {
        throw new Error('Missing operation marker');
      }

      expect(result.metadata.context.revision).toBe('7');
      expect(result.metadata.operation?.id).toBe(OPERATION);
      expect(result.metadata.refresh).toEqual(stable.refresh);
      expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
      expect(f.state.status()).toBe('AUTHENTICATED');
    },
  );

  it.each(['generation', 'lifecycle', 'session', 'account', 'token'])(
    'does not execute after %s supersession',
    async (change) => {
      const f = fixture();

      f.api.confirmLogout.mockImplementationOnce(() => {
        switch (change) {
          case 'generation':
            f.changeGeneration();
            break;
          case 'lifecycle':
            f.changeLifecycle();
            break;
          case 'session':
            f.changeSession();
            break;
          case 'account':
            f.changeAccount();
            break;
          case 'token':
            f.setToken('different.header.signature');
            break;
        }

        return of({
          operationId: OPERATION,
          confirmed: true as const,
        });
      });

      expect(await f.execution.run(f.state)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'SUPERSEDED' },
      });

      expect(f.api.executeLogout).not.toHaveBeenCalled();
      expect(f.storage.readLogout().kind).toBe('AVAILABLE');
    },
  );

  it('preserves a newer session after execution response', async () => {
    const f = fixture();

    f.api.executeLogout.mockImplementationOnce(() => {
      f.changeGeneration();
      f.changeLifecycle();
      f.changeSession();

      return of({
        operationId: OPERATION,
        contextRevision: '8',
      });
    });

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.getServerSessionId()).toBe(NEW_SESSION);
    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.storage.readLogout().kind).toBe('AVAILABLE');
  });

  it('rejects a changed persisted snapshot before execution', async () => {
    const f = fixture();

    f.api.confirmLogout.mockImplementationOnce(() => {
      f.setRaw(
        JSON.stringify({
          ...stable,
          context: {
            ...stable.context,
            revision: '8',
          },
        }),
      );

      return of({
        operationId: OPERATION,
        confirmed: true as const,
      });
    });

    await f.execution.run(f.state);

    expect(f.api.executeLogout).not.toHaveBeenCalled();
    expect(f.storage.read().kind).toBe('AVAILABLE');
  });

  it('never clears metadata for an invalid execution receipt', async () => {
    const f = fixture();

    f.api.executeLogout.mockReturnValueOnce(
      of({
        operationId: OPERATION,
        contextRevision: '9',
      }),
    );

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'UNCONFIRMED' },
    });

    expect(f.storage.readLogout().kind).toBe('AVAILABLE');
  });

  it('does not send preparation when storage writing fails', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage write unavailable');
    });

    await f.execution.run(f.state);

    expect(f.api.prepareLogout).not.toHaveBeenCalled();
  });

  it('does not start a second logout over unresolved metadata', async () => {
    const f = fixture();

    await f.execution.run(f.state);
    await f.execution.run(f.state);

    expect(f.api.prepareLogout).toHaveBeenCalledTimes(1);
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });
});

describe('explicit exact pending logout recovery', () => {
  async function interrupted() {
    const f = fixture();

    f.api.executeLogout.mockReturnValueOnce(throwError(() => new Error('Execution unconfirmed')));

    expect(await f.execution.run(f.state)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'UNCONFIRMED' },
    });

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);

    return f;
  }

  const uncertain = {
    kind: 'COMPLETED',
    value: { kind: 'UNCONFIRMED' },
  };

  it('resumes only the exact retained operation after pending status', async () => {
    const f = await interrupted();
    const original = f.raw();

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_COMMITTED',
        operationId: OPERATION,
        originalRevision: '7',
        contextRevision: '8',
      },
    });

    expect(f.api.prepareLogout).toHaveBeenCalledTimes(1);
    expect(f.api.confirmLogout).toHaveBeenCalledTimes(2);
    expect(f.api.logoutStatus).toHaveBeenCalledTimes(1);
    expect(f.api.executeLogout).toHaveBeenCalledTimes(2);
    expect(f.raw()).toBe(original);
    expect(f.raw()).not.toContain(EVIDENCE);
  });

  it('recovers a lost initial confirmation response', async () => {
    const f = fixture();

    f.api.confirmLogout.mockReturnValueOnce(
      throwError(() => new Error('Confirmation unconfirmed')),
    );

    await f.execution.run(f.state);

    expect(f.api.executeLogout).not.toHaveBeenCalled();

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'LOGOUT_COMMITTED' },
    });

    expect(f.api.prepareLogout).toHaveBeenCalledTimes(1);
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it('cannot resume without an original in-memory target', async () => {
    const f = await interrupted();
    const restarted = f.restart();

    expect(await restarted.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.confirmLogout).toHaveBeenCalledTimes(1);
    expect(f.api.logoutStatus).not.toHaveBeenCalled();
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it('rejects a substituted recovery operation identifier', async () => {
    const f = await interrupted();

    expect(await f.execution.resumePending(f.state, NEW_SESSION, '7')).toEqual(uncertain);

    expect(f.api.confirmLogout).toHaveBeenCalledTimes(1);
  });

  it.each(['6', '8', '07', '9'])('rejects substituted original revision %s', async (revision) => {
    const f = await interrupted();

    expect(await f.execution.resumePending(f.state, OPERATION, revision)).toEqual(uncertain);

    expect(f.api.confirmLogout).toHaveBeenCalledTimes(1);
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it.each(['generation', 'lifecycle', 'session', 'account', 'token'])(
    'rejects recovery after %s replacement',
    async (change) => {
      const f = await interrupted();
      const original = f.raw();

      switch (change) {
        case 'generation':
          f.changeGeneration();
          break;
        case 'lifecycle':
          f.changeLifecycle();
          break;
        case 'session':
          f.changeSession();
          break;
        case 'account':
          f.changeAccount();
          break;
        case 'token':
          f.setToken('different.header.signature');
          break;
      }

      expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'SUPERSEDED' },
      });

      expect(f.raw()).toBe(original);
      expect(f.api.confirmLogout).toHaveBeenCalledTimes(1);
      expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
    },
  );

  it('does not resume over a newer stored snapshot', async () => {
    const f = await interrupted();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '8',
      },
    });

    f.setRaw(newer);

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.raw()).toBe(newer);
    expect(f.api.confirmLogout).toHaveBeenCalledTimes(1);
  });

  it('never executes recovery when the browser lock is busy', async () => {
    const f = await interrupted();
    f.setBusy();

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual({ kind: 'BUSY' });

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 409, 429, 503])(
    'does not execute after recovery confirmation HTTP %i',
    async (status) => {
      const f = await interrupted();

      f.api.confirmLogout.mockReturnValueOnce(throwError(() => ({ status })));

      expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

      expect(f.api.logoutStatus).not.toHaveBeenCalled();
      expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
      expect(f.storage.readLogout().kind).toBe('AVAILABLE');
    },
  );

  it.each([401, 409, 503])(
    'does not execute after authoritative status HTTP %i',
    async (status) => {
      const f = await interrupted();

      f.api.logoutStatus.mockReturnValueOnce(throwError(() => ({ status })));

      expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

      expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
      expect(f.storage.readLogout().kind).toBe('AVAILABLE');
    },
  );

  it('does not execute again after authoritative committed status', async () => {
    const f = await interrupted();
    const original = f.raw();

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        operationId: OPERATION,
        outcome: 'LOGOUT_COMMITTED',
        originalRevision: '7',
        contextRevision: '8',
      }),
    );

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_COMMITTED',
        originalRevision: '7',
        contextRevision: '8',
      },
    });

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
    expect(f.raw()).toBe(original);
  });

  it('rejects a mismatched authoritative pending operation', async () => {
    const f = await interrupted();

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        operationId: NEW_SESSION,
        outcome: 'PENDING',
        originalRevision: '7',
        contextRevision: '7',
      }),
    );

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it('rejects pending status at an advanced revision', async () => {
    const f = await interrupted();

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        operationId: OPERATION,
        outcome: 'PENDING',
        originalRevision: '7',
        contextRevision: '8',
      }),
    );

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it('does not execute if the user session changes during status discovery', async () => {
    const f = await interrupted();

    f.api.logoutStatus.mockImplementationOnce(() => {
      f.changeGeneration();
      f.changeLifecycle();
      f.changeSession();

      return of({
        operationId: OPERATION,
        outcome: 'PENDING' as const,
        originalRevision: '7',
        contextRevision: '7',
      });
    });

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
    expect(f.state.getServerSessionId()).toBe(NEW_SESSION);
    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('does not automatically retry a failed explicit recovery execution', async () => {
    const f = await interrupted();

    f.api.executeLogout.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(2);
    expect(f.storage.readLogout().kind).toBe('AVAILABLE');
  });

  it('releases the in-memory execution target after verified commit', async () => {
    const f = await interrupted();

    await f.execution.resumePending(f.state, OPERATION, '7');

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(2);
    expect(f.api.confirmLogout).toHaveBeenCalledTimes(2);
  });

  it('does not re-execute after successful initial logout execution', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    expect(await f.execution.resumePending(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });
});

describe('exact committed logout acknowledgement', () => {
  const expectedReceipt = {
    kind: 'COMPLETED',
    value: {
      kind: 'LOGOUT_ACKNOWLEDGED',
      operationId: OPERATION,
      originalRevision: '7',
      contextRevision: '8',
      acknowledgedAt: '2026-12-19T12:01:00.000Z',
    },
  };

  const uncertain = {
    kind: 'COMPLETED',
    value: { kind: 'UNCONFIRMED' },
  };

  async function committed() {
    const f = fixture();

    expect(await f.execution.run(f.state)).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'LOGOUT_COMMITTED' },
    });

    return f;
  }

  const acknowledge = (f: ReturnType<typeof fixture>) =>
    f.execution.acknowledgeCommitted(f.state, OPERATION, '7');

  it('finalizes exact acknowledged logout metadata', async () => {
    const f = await committed();

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: {
        ...stable,
        context: {
          ...stable.context,
          revision: '8',
        },
        refresh: null,
        operation: null,
        preparation: null,
      },
    });

    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);

    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.raw()).not.toContain(EVIDENCE);
  });

  it('supports acknowledgement after a lost execution response', async () => {
    const f = fixture();

    f.api.executeLogout.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    await f.execution.run(f.state);

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);

    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('does not require a status request before acknowledgement', async () => {
    const f = await committed();

    f.api.logoutStatus.mockReturnValue(throwError(() => ({ status: 409 })));

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    expect(f.api.logoutStatus).not.toHaveBeenCalled();
  });

  it('supports exact retry after an uncertain acknowledgement response', async () => {
    const f = await committed();
    const original = f.raw();

    f.api.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(original);

    expect(await acknowledge(f)).toEqual(expectedReceipt);
    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(2);
    expect(f.api.executeLogout).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 409, 429, 503])(
    'retains logout metadata after acknowledgement HTTP %i',
    async (status) => {
      const f = await committed();
      const original = f.raw();

      f.api.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status })));

      expect(await acknowledge(f)).toEqual(uncertain);
      expect(f.raw()).toBe(original);
      expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);
      expect(f.state.status()).toBe('AUTHENTICATED');
    },
  );

  it('rejects acknowledgement for an unrelated operation', async () => {
    const f = await committed();

    expect(await f.execution.acknowledgeCommitted(f.state, NEW_SESSION, '7')).toEqual(uncertain);

    expect(f.api.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it.each(['6', '8', '9', '07'])(
    'rejects substituted acknowledgement revision %s',
    async (revision) => {
      const f = await committed();

      expect(await f.execution.acknowledgeCommitted(f.state, OPERATION, revision)).toEqual(
        uncertain,
      );

      expect(f.api.acknowledgeLogout).not.toHaveBeenCalled();
    },
  );

  it.each([
    { operationId: NEW_SESSION },
    { originalRevision: '6' },
    { contextRevision: '7' },
    { contextRevision: '9' },
    { acknowledgedAt: 'invalid' },
    { acknowledgedAt: '2026-12-20T12:00:00.000Z' },
  ])('rejects invalid acknowledgement evidence %j', async (change) => {
    const f = await committed();
    const original = f.raw();

    f.api.acknowledgeLogout.mockReturnValueOnce(
      of({
        operationId: OPERATION,
        outcome: 'LOGOUT_ACKNOWLEDGED' as const,
        originalRevision: '7',
        contextRevision: '8',
        acknowledgedAt: '2026-12-19T12:01:00.000Z',
        ...change,
      }),
    );

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(original);
  });

  it.each(['generation', 'lifecycle', 'session', 'account'])(
    'preserves a newer %s before acknowledgement',
    async (change) => {
      const f = await committed();
      const original = f.raw();

      switch (change) {
        case 'generation':
          f.changeGeneration();
          break;
        case 'lifecycle':
          f.changeLifecycle();
          break;
        case 'session':
          f.changeSession();
          break;
        case 'account':
          f.changeAccount();
          break;
      }

      expect(await acknowledge(f)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'SUPERSEDED' },
      });

      expect(f.raw()).toBe(original);
      expect(f.api.acknowledgeLogout).not.toHaveBeenCalled();
    },
  );

  it('preserves a newer session during acknowledgement', async () => {
    const f = await committed();
    const original = f.raw();

    f.api.acknowledgeLogout.mockImplementationOnce(() => {
      f.changeGeneration();
      f.changeLifecycle();
      f.changeSession();

      return of({
        operationId: OPERATION,
        outcome: 'LOGOUT_ACKNOWLEDGED' as const,
        originalRevision: '7',
        contextRevision: '8',
        acknowledgedAt: '2026-12-19T12:01:00.000Z',
      });
    });

    expect(await acknowledge(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.getServerSessionId()).toBe(NEW_SESSION);
    expect(f.state.status()).toBe('AUTHENTICATED');
    expect(f.raw()).toBe(original);
  });

  it('does not overwrite newer metadata during acknowledgement', async () => {
    const f = await committed();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
    });

    f.api.acknowledgeLogout.mockImplementationOnce(() => {
      f.setRaw(newer);

      return of({
        operationId: OPERATION,
        outcome: 'LOGOUT_ACKNOWLEDGED' as const,
        originalRevision: '7',
        contextRevision: '8',
        acknowledgedAt: '2026-12-19T12:01:00.000Z',
      });
    });

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(newer);
  });

  it('supports exact acknowledgement retry after failed persistence', async () => {
    const f = await committed();
    const original = f.raw();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Write unconfirmed');
    });

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(original);

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(2);
  });

  it('reconciles a successfully written but unconfirmed local snapshot', async () => {
    const f = await committed();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.setRaw(value);

      f.getItem.mockImplementationOnce(() => {
        throw new Error('Read-back unavailable');
      });
    });

    expect(await acknowledge(f)).toEqual(uncertain);

    expect(f.storage.read()).toMatchObject({
      kind: 'AVAILABLE',
      metadata: {
        context: { revision: '8' },
        refresh: null,
        operation: null,
        preparation: null,
      },
    });

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    // The original server response was already verified.
    // No second mutation is needed to verify the exact
    // final local snapshot.
    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge twice after verified finalization', async () => {
    const f = await committed();

    expect(await acknowledge(f)).toEqual(expectedReceipt);
    const original = f.raw();

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    expect(f.raw()).toBe(original);
    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('does not use an old verified receipt over newer metadata', async () => {
    const f = await committed();

    expect(await acknowledge(f)).toEqual(expectedReceipt);

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
    });

    f.setRaw(newer);

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(newer);

    expect(f.api.acknowledgeLogout).toHaveBeenCalledTimes(1);
  });

  it('cannot acknowledge with a newly reconstructed execution instance', async () => {
    const f = await committed();
    const restarted = f.restart();

    expect(await restarted.acknowledgeCommitted(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.api.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it('does not acknowledge without the exclusive browser lock', async () => {
    const f = await committed();
    f.setBusy();

    expect(await acknowledge(f)).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.acknowledgeLogout).not.toHaveBeenCalled();
  });

  it('never reports pending-operation HTTP conflict as acknowledgement', async () => {
    const f = fixture();

    f.api.confirmLogout.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    await f.execution.run(f.state);

    const original = f.raw();

    f.api.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    expect(await acknowledge(f)).toEqual(uncertain);
    expect(f.raw()).toBe(original);
    expect(f.api.executeLogout).not.toHaveBeenCalled();
  });
});

describe('exact local acknowledged logout finalization', () => {
  const success = {
    kind: 'COMPLETED',
    value: {
      kind: 'LOGGED_OUT',
      sessionId: SESSION,
    },
  };

  const uncertain = {
    kind: 'COMPLETED',
    value: { kind: 'UNCONFIRMED' },
  };

  async function acknowledged() {
    const f = fixture();

    await f.execution.run(f.state);

    expect(await f.execution.acknowledgeCommitted(f.state, OPERATION, '7')).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_ACKNOWLEDGED',
      },
    });

    return f;
  }

  const finalize = (f: ReturnType<typeof fixture>) =>
    f.execution.finalizeAcknowledged(f.state, OPERATION, '7');

  it('clears only the exact acknowledged original session', async () => {
    const f = await acknowledged();

    expect(await finalize(f)).toEqual(success);

    expect(f.finishAsAnonymous).toHaveBeenCalledExactlyOnceWith(10);

    expect(f.state.status()).toBe('ANONYMOUS');
    expect(f.state.getGeneration()).toBe(11);
    expect(f.state.account()).toBeNull();
    expect(f.state.getServerSessionId()).toBeNull();
    expect(f.state.getSessionLifecycleId()).toBeNull();
    expect(f.state.getAccessToken()).toBeNull();
    expect(f.state.getAccessTokenForLogout()).toBeNull();
  });

  it('requires verified acknowledgement before local clearing', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    expect(await finalize(f)).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('does not clear after uncertain acknowledgement', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    f.api.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    await f.execution.acknowledgeCommitted(f.state, OPERATION, '7');

    expect(await finalize(f)).toEqual(uncertain);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('requires the exact original operation identifier', async () => {
    const f = await acknowledged();

    expect(await f.execution.finalizeAcknowledged(f.state, NEW_SESSION, '7')).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('requires the exact original revision', async () => {
    const f = await acknowledged();

    expect(await f.execution.finalizeAcknowledged(f.state, OPERATION, '8')).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it.each(['generation', 'lifecycle', 'session', 'account'])(
    'preserves a superseding %s',
    async (change) => {
      const f = await acknowledged();

      switch (change) {
        case 'generation':
          f.changeGeneration();
          break;
        case 'lifecycle':
          f.changeLifecycle();
          break;
        case 'session':
          f.changeSession();
          break;
        case 'account':
          f.changeAccount();
          break;
      }

      expect(await finalize(f)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'SUPERSEDED' },
      });

      expect(f.finishAsAnonymous).not.toHaveBeenCalled();
      expect(f.state.status()).toBe('AUTHENTICATED');
    },
  );

  it('preserves a newer independently established session', async () => {
    const f = await acknowledged();

    f.establishNewSession();

    expect(await finalize(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.getServerSessionId()).toBe(NEW_SESSION);

    expect(f.state.getAccessToken()).toBe('new.header.signature');

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear when newer durable metadata exists', async () => {
    const f = await acknowledged();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
    });

    f.setRaw(newer);

    expect(await finalize(f)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear when acknowledged metadata is missing', async () => {
    const f = await acknowledged();

    f.setRaw('invalid');

    expect(await finalize(f)).toEqual(uncertain);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear without the exclusive browser lock', async () => {
    const f = await acknowledged();
    f.setBusy();

    expect(await finalize(f)).toEqual({
      kind: 'BUSY',
    });

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear after a generation-guard rejection', async () => {
    const f = await acknowledged();

    f.finishAsAnonymous.mockReturnValueOnce(false);

    expect(await finalize(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('does not report completion if anonymous transition is unverified', async () => {
    const f = await acknowledged();

    f.finishAsAnonymous.mockReturnValueOnce(true);

    expect(await finalize(f)).toEqual(uncertain);
    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('returns exact previous completion without clearing twice', async () => {
    const f = await acknowledged();

    expect(await finalize(f)).toEqual(success);
    expect(await finalize(f)).toEqual(success);

    expect(f.finishAsAnonymous).toHaveBeenCalledTimes(1);
  });

  it('cannot reuse completed proof to clear a later session', async () => {
    const f = await acknowledged();

    expect(await finalize(f)).toEqual(success);

    f.establishNewSession();

    expect(await finalize(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.finishAsAnonymous).toHaveBeenCalledTimes(1);
    expect(f.state.getServerSessionId()).toBe(NEW_SESSION);
  });

  it('does not accept a reconstructed application as proof', async () => {
    const f = await acknowledged();
    const restarted = f.restart();

    expect(await restarted.finalizeAcknowledged(f.state, OPERATION, '7')).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });
});

describe('logout recovery restriction integration', () => {
  it('retains restriction until verified local finalization', async () => {
    const f = fixture();

    expect(f.restriction.required()).toBe(false);

    await f.execution.run(f.state);

    expect(f.restriction.required()).toBe(true);

    await f.execution.acknowledgeCommitted(f.state, OPERATION, '7');

    expect(f.restriction.required()).toBe(true);

    expect(await f.execution.finalizeAcknowledged(f.state, OPERATION, '7')).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'LOGGED_OUT' },
    });

    expect(f.restriction.required()).toBe(false);
  });

  it('retains restriction after uncertain execution', async () => {
    const f = fixture();

    f.api.executeLogout.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    await f.execution.run(f.state);

    expect(f.restriction.required()).toBe(true);
  });

  it('retains restriction after uncertain acknowledgement', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    f.api.acknowledgeLogout.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    await f.execution.acknowledgeCommitted(f.state, OPERATION, '7');

    expect(f.restriction.required()).toBe(true);
  });

  it('preserves restriction and a newer local session', async () => {
    const f = fixture();

    await f.execution.run(f.state);

    await f.execution.acknowledgeCommitted(f.state, OPERATION, '7');

    f.establishNewSession();

    await f.execution.finalizeAcknowledged(f.state, OPERATION, '7');

    expect(f.restriction.required()).toBe(true);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not claim restriction when the lock is busy', async () => {
    const f = fixture();
    f.setBusy();

    await f.execution.run(f.state);

    expect(f.restriction.required()).toBe(false);
  });

  it('fails closed after uncertain preparation persistence', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage unavailable');
    });

    await f.execution.run(f.state);

    expect(f.restriction.required()).toBe(true);
    expect(f.api.prepareLogout).not.toHaveBeenCalled();
  });
});

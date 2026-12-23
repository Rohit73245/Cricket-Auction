import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';

import {
  BrowserAuthLock,
  BROWSER_AUTH_LOCK_NAME,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  BrowserDurablePreparation,
} from './browser-durable-preparation';

import {
  BrowserSessionExecution,
  type LockHeldSessionAdoption,
} from './browser-session-execution';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';
const REQUEST = '18000000-0000-4000-8000-000000000002';
const USER = '18000000-0000-4000-8000-000000000003';
const SESSION_ID = '18000000-0000-4000-8000-000000000004';

const CREATED = '2026-12-15T00:00:00.000Z';
const EXPIRES = '2027-01-14T00:00:00.000Z';
const OP_EXPIRES = '2026-12-16T00:00:00.000Z';

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

function fixture(
  kind: 'EMAIL_LOGIN' |
    'SESSION_REFRESH' |
    'SESSION_RESTORE' = 'EMAIL_LOGIN',
  adoptSession?: LockHeldSessionAdoption,
  boundRestoration = false,
) {
  const rotation = kind !== 'EMAIL_LOGIN';

  const session = {
    userId: USER,
    sessionId: SESSION_ID,
    accessToken: 'fixture.access.signature',
    tokenType: 'Bearer' as const,
    expiresIn: 900,
    sessionCreatedAt: CREATED,
    sessionExpiresAt: EXPIRES,
    refreshCookieSlot: 'c'.repeat(64),
    refreshGeneration: boundRestoration ? '1' : (rotation ? '8' : '0'),
    contextRevision: '3',
  };

  let raw = JSON.stringify({
    version: 2,
    preparation: null,
    context: {
      slot: 'a'.repeat(64),
      revision: '2',
      expiresAt: rotation ? EXPIRES : OP_EXPIRES,
    },
    operation: null,
    refresh: rotation ? {
      slot: 'd'.repeat(64),
      generation: boundRestoration ? '0' : '7',
      expiresAt: EXPIRES,
    } : null,
  });

  let available = true;
  let now = Date.parse(CREATED);
  let held = false;

  const locks = {
    request: vi.fn(async (
      _name: string,
      _options: LockOptions,
      callback: (lock: Lock | null) => Promise<unknown>,
    ) => {
      held = true;

      try {
        return await callback({
          name: BROWSER_AUTH_LOCK_NAME,
          mode: 'exclusive',
        } as Lock);
      } finally {
        held = false;
      }
    }),
  };

  const lock = new BrowserAuthLock(
    locks as unknown as LockManager,
    () => available,
  );

  const adapter = {
    getItem: vi.fn(() => raw),
    setItem: vi.fn((_key: string, value: string) => {
      expect(held).toBe(true);
      raw = value;
    }),
  };

  const storage = new BrowserCoordinationStorage(
    adapter,
    () => available,
  );

  const notification = {
    publish: vi.fn(() => true),
  };

  const api = {
    prepareDurableOperation:
      vi.fn<CoordinatedAuthApiService['prepareDurableOperation']>(
        () => of({
          requestId: REQUEST,
          operationId: ID,
          kind,
          operationSlot: 'b'.repeat(64),
          expiresAt: OP_EXPIRES,
        }),
      ),
    confirmOperation:
      vi.fn<CoordinatedAuthApiService['confirmOperation']>(
        () => of({
          operationId: ID,
          confirmed: true,
        }),
      ),
    preparationStatus:
      vi.fn<CoordinatedAuthApiService['preparationStatus']>(
        () => of({
          requestId: REQUEST,
          outcome: 'NOT_RECORDED',
        }),
      ),
    cancelPreparationRequest:
      vi.fn<CoordinatedAuthApiService['cancelPreparationRequest']>(
        () => of({
          requestId: REQUEST,
          cancelled: true,
        }),
      ),
    login: vi.fn<CoordinatedAuthApiService['login']>(
      () => {
        expect(held).toBe(true);
        return of(session);
      },
    ),
    refresh: vi.fn<CoordinatedAuthApiService['refresh']>(
      () => of(session),
    ),
    restore: vi.fn<CoordinatedAuthApiService['restore']>(
      () => of(session),
    ),
    restoreAcknowledgedLogin:
      vi.fn<CoordinatedAuthApiService['restoreAcknowledgedLogin']>(
        () => {
          expect(held).toBe(true);
          return of(session);
        },
      ),
    status: vi.fn<CoordinatedAuthApiService['status']>()
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockReturnValueOnce(of({
        outcome: 'ACKNOWLEDGED',
        contextRevision: '3',
        originalRevision: '2',
      })),
    acknowledge:
      vi.fn<CoordinatedAuthApiService['acknowledge']>(
        () => {
          expect(held).toBe(true);
          return of({
            acknowledged: true,
            outcome: 'SESSION',
          });
        },
      ),
  };

  const preparation = new BrowserDurablePreparation(
    lock,
    storage,
    notification,
    api,
    () => REQUEST,
    () => now,
  );

  const execution = new BrowserSessionExecution(
    preparation,
    storage,
    notification,
    api,
    () => now,
    adoptSession,
  );

  return {
    api, execution, adapter, locks, session, notification,
    lock,
    replaceStored: (value: unknown) => {
      raw = JSON.stringify(value);
    },
    stored: () => JSON.parse(raw),
    lockHeld: () => held,
    supersede: () => {
      const metadata = JSON.parse(raw);
      metadata.context.revision = '4';
      raw = JSON.stringify(metadata);
    },
    login: () => execution.login('fixture-user', 'password'),
    close: () => { available = false; },
    expire: () => { now = Date.parse(OP_EXPIRES); },
    advance: (milliseconds: number) => { now += milliseconds; },
  };
}

describe('lock-held session execution', () => {
  it('observes confirmed identity before dispatching login',
    async () => {
      const f = fixture();

      const observe = vi.fn((identity: Readonly<{
        operationId: string;
        contextRevision: string;
      }>) => {
        expect(f.lockHeld()).toBe(true);

        expect(f.api.confirmOperation)
          .toHaveBeenCalledTimes(1);

        expect(f.api.login).not.toHaveBeenCalled();

        expect(f.stored().operation.id).toBe(ID);

        expect(Object.isFrozen(identity)).toBe(true);

        expect(identity).toEqual({
          operationId: ID,
          contextRevision: '2',
        });
      });

      const result = await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        undefined,
        observe,
      );

      expect(result).toMatchObject({
        kind: 'COMPLETED',
        value: { kind: 'SESSION_FINALIZED' },
      });

      expect(observe).toHaveBeenCalledTimes(1);
      expect(f.api.login).toHaveBeenCalledTimes(1);
      expect(f.locks.request).toHaveBeenCalledTimes(1);
    },
  );

  it('does not dispatch login when identity observation throws',
    async () => {
      const f = fixture();

      const observe = vi.fn(() => {
        throw new Error('Identity rejected');
      });

      expect(await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        undefined,
        observe,
      )).toEqual({ kind: 'UNCONFIRMED' });

      expect(observe).toHaveBeenCalledTimes(1);
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.stored().operation.id).toBe(ID);
    },
  );

  it('does not dispatch login after observer supersession',
    async () => {
      const f = fixture();

      const observe = vi.fn(() => f.supersede());

      expect(await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        undefined,
        observe,
      )).toEqual(REQUIRED);

      expect(observe).toHaveBeenCalledTimes(1);
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.stored().context.revision).toBe('4');
    },
  );

  it('does not dispatch login after observer expiry',
    async () => {
      const f = fixture();

      const observe = vi.fn(() => f.expire());

      expect(await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        undefined,
        observe,
      )).toEqual(REQUIRED);

      expect(observe).toHaveBeenCalledTimes(1);
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.stored().operation.id).toBe(ID);
    },
  );

  it('rechecks eligibility after identity observation',
    async () => {
      const f = fixture();

      let eligible = true;

      const observe = vi.fn(() => {
        eligible = false;
      });

      expect(await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        () => eligible,
        observe,
      )).toEqual(REQUIRED);

      expect(observe).toHaveBeenCalledTimes(1);
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('does not observe identity before confirmation succeeds',
    async () => {
      const f = fixture();

      f.api.confirmOperation.mockReturnValueOnce(
        throwError(() => new Error('Confirmation interrupted')),
      );

      const observe = vi.fn();

      await f.execution.login(
        'fixture-user',
        'password',
        undefined,
        undefined,
        observe,
      );

      expect(observe).not.toHaveBeenCalled();
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('finalizes login using exactly one browser lock', async () => {
    const f = fixture();

    const result = await f.login();

    expect(result).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: f.session,
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.login).toHaveBeenCalledTimes(1);
    expect(f.api.status).toHaveBeenCalledTimes(2);
    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
    expect(f.adapter.setItem).toHaveBeenCalledTimes(4);

    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh.generation).toBe('0');
    expect(f.stored().context.revision).toBe('3');
  });

  it('never persists authentication credentials', async () => {
    const f = fixture();

    await f.login();

    const writes = JSON.stringify(
      f.adapter.setItem.mock.calls,
    );

    for (const secret of [
      'fixture-user',
      'password',
      f.session.accessToken,
      USER,
      SESSION_ID,
    ]) {
      expect(writes).not.toContain(secret);
    }
  });

  it('finalizes a bound refresh', async () => {
    const f = fixture('SESSION_REFRESH');

    expect(await f.execution.refresh(
      'signed.access.evidence', USER, SESSION_ID,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(f.stored().refresh.generation).toBe('8');
    expect(f.stored().refresh.expiresAt).toBe(EXPIRES);
    expect(f.locks.request).toHaveBeenCalledTimes(1);
  });

  it('finalizes cookie-only restoration', async () => {
    const f = fixture('SESSION_RESTORE');

    expect(await f.execution.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(f.api.restore).toHaveBeenCalledExactlyOnceWith({
      contextSlot: 'a'.repeat(64),
      contextRevision: '2',
      operationSlot: 'b'.repeat(64),
    }, 'd'.repeat(64));

    expect(f.stored().refresh.generation).toBe('8');
  });

  it('rejects mismatched refresh identity', async () => {
    const f = fixture('SESSION_REFRESH');

    expect(await f.execution.refresh(
      'signed.access.evidence', 'wrong-user', SESSION_ID,
    )).toEqual(REQUIRED);

    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(ID);
  });

  it('rejects mismatched refresh session', async () => {
    const f = fixture('SESSION_REFRESH');

    expect(await f.execution.refresh(
      'signed.access.evidence', USER, 'wrong-session',
    )).toEqual(REQUIRED);

    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it('preserves operation after lost login response', async () => {
    const f = fixture();

    f.api.login.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.login()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'EMAIL_LOGIN_RECOVERY_REQUIRED',
        operationId: '18000000-0000-4000-8000-000000000001',
        contextRevision: '2',
      },
    });

    expect(f.stored().operation.id).toBe(ID);
    expect(f.api.acknowledge).not.toHaveBeenCalled();

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.login).toHaveBeenCalledTimes(1);
  });

  it('rejects failure identity after metadata replacement',
    async () => {
      const f = fixture();

      f.api.login.mockImplementationOnce(() => {
        f.supersede();
        return throwError(() => new Error('Interrupted'));
      });

      expect(await f.login()).toEqual(REQUIRED);
      expect(f.api.login).toHaveBeenCalledTimes(1);
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.stored().context.revision).toBe('4');
      expect(f.stored().operation.id).toBe(ID);
    },
  );

  it('rejects failure identity after operation expiry',
    async () => {
      const f = fixture();

      f.api.login.mockImplementationOnce(() => {
        f.expire();
        return throwError(() => new Error('Interrupted'));
      });

      expect(await f.login()).toEqual(REQUIRED);
      expect(f.api.login).toHaveBeenCalledTimes(1);
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.stored().operation.id).toBe(ID);
    },
  );

  it('does not expose failure identity after runtime closure',
    async () => {
      const f = fixture();

      f.api.login.mockImplementationOnce(() => {
        f.close();
        return throwError(() => new Error('Interrupted'));
      });

      expect(await f.login()).toEqual({
        kind: 'UNCONFIRMED',
      });

      expect(f.api.login).toHaveBeenCalledTimes(1);
      expect(f.api.acknowledge).not.toHaveBeenCalled();
    },
  );

  it('does not acknowledge an unverified commit', async () => {
    const f = fixture();

    f.api.status.mockReset();
    f.api.status.mockReturnValue(of({
      outcome: 'SUPERSEDED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(ID);
  });

  it('preserves committed metadata after lost acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledge.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.login()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.stored().operation.id).toBe(ID);
    expect(f.stored().context.revision).toBe('3');
    expect(f.stored().refresh.slot).toBe('c'.repeat(64));
  });

  it('rejects revoked acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledge.mockReturnValueOnce(of({
      acknowledged: true,
      outcome: 'REVOKED',
    }));

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
  });

  it('preserves operation after lost final verification', async () => {
    const f = fixture();

    f.api.status.mockReset();

    f.api.status
      .mockReturnValueOnce(of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      }))
      .mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

    expect(await f.login()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.stored().operation.id).toBe(ID);
  });

  it('blocks acknowledgement after storage failure', async () => {
    const f = fixture();

    f.api.login.mockImplementationOnce(() => {
      f.adapter.setItem.mockImplementationOnce(() => {});
      return of(f.session);
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it('blocks acknowledgement after notification failure', async () => {
    const f = fixture();

    f.api.login.mockImplementationOnce(() => {
      f.notification.publish.mockReturnValueOnce(false);
      return of(f.session);
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(ID);
  });

  it('blocks execution after runtime closure', async () => {
    const f = fixture();

    f.api.confirmOperation.mockImplementationOnce(() => {
      f.close();

      return of({
        operationId: ID,
        confirmed: true,
      });
    });

    expect(await f.login()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.api.login).not.toHaveBeenCalled();
  });

  it('blocks acknowledgement after operation expiry', async () => {
    const f = fixture();

    f.api.login.mockImplementationOnce(() => {
      f.expire();
      return of(f.session);
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });
});


describe('Access credential receipt lifetime', () => {
  it('preserves receipt time across delayed acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledge.mockImplementationOnce(() => {
      f.advance(120_000);
      return of({
        acknowledged: true,
        outcome: 'SESSION',
      });
    });

    expect(await f.login()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        receivedAt: Date.parse(CREATED),
      },
    });
  });

  it('rejects access expiry before acknowledgement', async () => {
    const f = fixture();

    f.api.status.mockReset();
    f.api.status.mockImplementationOnce(() => {
      f.advance(900_000);
      return of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      });
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(ID);
  });

  it('retains operation when access expires during acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledge.mockImplementationOnce(() => {
      f.advance(900_000);
      return of({
        acknowledged: true,
        outcome: 'SESSION',
      });
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
  });

  it('rejects a backwards clock change', async () => {
    const f = fixture();

    f.api.status.mockReset();
    f.api.status.mockImplementationOnce(() => {
      f.advance(-1000);
      return of({
        outcome: 'SESSION_COMMITTED',
        contextRevision: '3',
        originalRevision: '2',
      });
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it('preserves receipt time for bound refresh', async () => {
    const f = fixture('SESSION_REFRESH');

    expect(await f.execution.refresh(
      'signed.access.evidence', USER, SESSION_ID,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        receivedAt: Date.parse(CREATED),
      },
    });
  });

  it('preserves receipt time for restoration', async () => {
    const f = fixture('SESSION_RESTORE');

    expect(await f.execution.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        receivedAt: Date.parse(CREATED),
      },
    });
  });
});


describe('Lock-held session adoption', () => {
  it('adopts finalized credentials before releasing the lock', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('EMAIL_LOGIN', adopt);

    adopt.mockImplementation(async (evidence, isCurrent) => {
      expect(f.lockHeld()).toBe(true);
      expect(isCurrent()).toBe(true);
      expect(evidence.receivedAt).toBe(Date.parse(CREATED));
      expect(evidence.session).toEqual(f.session);
      expect(f.stored().operation).toBeNull();
      expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
      expect(f.api.status).toHaveBeenCalledTimes(2);
      return true;
    });

    expect(await f.login()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adopt).toHaveBeenCalledTimes(1);
    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.lockHeld()).toBe(false);
  });

  it('invalidates adoption authorization after callback completion', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>(
      async () => true,
    );

    const f = fixture('EMAIL_LOGIN', adopt);

    await f.login();

    const guard = adopt.mock.calls[0][1];
    expect(guard()).toBe(false);
  });

  it('rejects unsuccessful adoption', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>(
      async () => false,
    );

    const f = fixture('EMAIL_LOGIN', adopt);

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh.slot).toBe('c'.repeat(64));
    expect(f.api.login).toHaveBeenCalledTimes(1);
  });

  it('sanitizes adoption exceptions without replay', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>(
      async () => {
        throw new Error('Interrupted adoption');
      },
    );

    const f = fixture('EMAIL_LOGIN', adopt);

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.api.login).toHaveBeenCalledTimes(1);
    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
  });

  it('rejects superseded metadata during adoption', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('EMAIL_LOGIN', adopt);

    adopt.mockImplementation(async (_, isCurrent) => {
      f.supersede();
      expect(isCurrent()).toBe(false);
      return true;
    });

    expect(await f.login()).toEqual(REQUIRED);
    expect(f.stored().context.revision).toBe('4');
  });

  it('rejects access expiry during adoption', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('EMAIL_LOGIN', adopt);

    adopt.mockImplementation(async (_, isCurrent) => {
      f.advance(900_000);
      expect(isCurrent()).toBe(false);
      return true;
    });

    expect(await f.login()).toEqual(REQUIRED);
  });

  it('never invokes adoption for an unverified session', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('EMAIL_LOGIN', adopt);

    f.api.status.mockReset();
    f.api.status.mockReturnValue(of({
      outcome: 'SUPERSEDED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    expect(await f.login()).toEqual(REQUIRED);
    expect(adopt).not.toHaveBeenCalled();
  });

  it('uses the same adoption boundary for refresh', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('SESSION_REFRESH', adopt);

    adopt.mockImplementation(async (_, isCurrent) => {
      expect(f.lockHeld()).toBe(true);
      return isCurrent();
    });

    expect(await f.execution.refresh(
      'signed.access.evidence', USER, SESSION_ID,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adopt).toHaveBeenCalledTimes(1);
  });

  it('uses the same adoption boundary for restoration', async () => {
    const adopt = vi.fn<LockHeldSessionAdoption>();
    const f = fixture('SESSION_RESTORE', adopt);

    adopt.mockImplementation(async (_, isCurrent) => {
      expect(f.lockHeld()).toBe(true);
      return isCurrent();
    });

    expect(await f.execution.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adopt).toHaveBeenCalledTimes(1);
  });
});


describe('Operation-specific session adoption', () => {
  it('uses the explicitly supplied login callback', async () => {
    const fallback = vi.fn<LockHeldSessionAdoption>(
      async () => false,
    );

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_, isCurrent) => isCurrent(),
    );

    const f = fixture('EMAIL_LOGIN', fallback);

    expect(await f.execution.login(
      'fixture_user',
      'fixture-password',
      adoption,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adoption).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('retains the shared lock for explicit refresh adoption', async () => {
    const f = fixture('SESSION_REFRESH');

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_, isCurrent) => {
        expect(f.lockHeld()).toBe(true);
        return isCurrent();
      },
    );

    expect(await f.execution.refresh(
      'signed.access.evidence',
      USER,
      SESSION_ID,
      adoption,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adoption).toHaveBeenCalledTimes(1);
  });

  it('retains the shared lock for explicit restoration adoption', async () => {
    const f = fixture('SESSION_RESTORE');

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_, isCurrent) => {
        expect(f.lockHeld()).toBe(true);
        return isCurrent();
      },
    );

    expect(await f.execution.restore(
      adoption,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adoption).toHaveBeenCalledTimes(1);
  });

  it('does not fall back after explicit adoption failure', async () => {
    const fallback = vi.fn<LockHeldSessionAdoption>(
      async () => true,
    );

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async () => false,
    );

    const f = fixture('SESSION_RESTORE', fallback);

    expect(await f.execution.restore(
      adoption,
    )).toEqual(REQUIRED);

    expect(adoption).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(f.api.restore).toHaveBeenCalledTimes(1);
  });

  it('rejects expired operation-specific adoption', async () => {
    const f = fixture('SESSION_RESTORE');

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_, isCurrent) => {
        f.advance(900000);
        return isCurrent();
      },
    );

    expect(await f.execution.restore(
      adoption,
    )).toEqual(REQUIRED);

    expect(adoption).toHaveBeenCalledTimes(1);
    expect(f.api.restore).toHaveBeenCalledTimes(1);
  });

  it('does not invoke explicit adoption on unverified finalization', async () => {
    const f = fixture('SESSION_RESTORE');

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async () => true,
    );

    f.api.status.mockReset();
    f.api.status.mockReturnValue(of({
      outcome: 'SUPERSEDED',
      contextRevision: '3',
      originalRevision: '2',
    }));

    expect(await f.execution.restore(
      adoption,
    )).toEqual(REQUIRED);

    expect(adoption).not.toHaveBeenCalled();
  });
});


describe('Live lock-held session eligibility', () => {
  const kinds = [
    'EMAIL_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const;

  for (const kind of kinds) {
    function invoke(
      f: ReturnType<typeof fixture>,
      eligibility: () => boolean,
    ) {
      switch (kind) {
        case 'EMAIL_LOGIN':
          return f.execution.login(
            'fixture-user', 'password', undefined, eligibility,
          );

        case 'SESSION_REFRESH':
          return f.execution.refresh(
            'signed.access.evidence',
            USER,
            SESSION_ID,
            undefined,
            eligibility,
          );

        case 'SESSION_RESTORE':
          return f.execution.restore(undefined, eligibility);
      }
    }

    function expectNoMutation(f: ReturnType<typeof fixture>) {
      expect(f.api.login).not.toHaveBeenCalled();
      expect(f.api.refresh).not.toHaveBeenCalled();
      expect(f.api.restore).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
    }

    it(`rejects ${kind} before durable preparation`, async () => {
      const f = fixture(kind);

      const eligibility = vi.fn(() => {
        expect(f.lockHeld()).toBe(true);
        return false;
      });

      expect(await invoke(f, eligibility)).toEqual(REQUIRED);

      expect(eligibility).toHaveBeenCalled();
      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expectNoMutation(f);
    });

    it(`rejects throwing eligibility for ${kind}`, async () => {
      const f = fixture(kind);

      expect(await invoke(f, () => {
        throw new Error('Synthetic eligibility failure');
      })).toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
      expect(f.adapter.setItem).not.toHaveBeenCalled();
      expectNoMutation(f);
    });

    it(`blocks ${kind} after preparation invalidation`, async () => {
      const f = fixture(kind);

      let eligible = true;

      f.api.confirmOperation.mockImplementationOnce(() => {
        eligible = false;

        return of({
          operationId: ID,
          confirmed: true,
        });
      });

      expect(await invoke(f, () => {
        expect(f.lockHeld()).toBe(true);
        return eligible;
      })).toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation).toHaveBeenCalledTimes(1);
      expect(f.api.confirmOperation).toHaveBeenCalledTimes(1);
      expect(f.stored().operation.id).toBe(ID);
      expectNoMutation(f);
    });
  }
});


describe('bound acknowledged-login restoration', () => {
  const predecessor: Readonly<{
    operationId: string;
    userId: string;
    sessionId: string;
  }> = Object.freeze({
    operationId: '18000000-0000-4000-8000-000000000005',
    userId: USER,
    sessionId: SESSION_ID,
  });

  function setup() {
    const f = fixture('SESSION_RESTORE', undefined, true);
    const expected = f.stored();

    const authorization = vi.fn(() => true);

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_evidence, isCurrent) => {
        expect(f.lockHeld()).toBe(true);
        return isCurrent();
      },
    );

    const restore = (
      snapshot = expected,
      identity = predecessor,
    ) => f.execution.restoreAcknowledgedLogin(
      snapshot,
      identity,
      f.api,
      authorization,
      adoption,
    );

    return {
      ...f,
      expected,
      authorization,
      adoption,
      restore,
    };
  }

  it('retains exact ordinary restoration evidence before adoption', async () => {
    const f = setup();

    const revision = (
      BigInt(f.expected.context.revision) - 1n
    ).toString();

    f.adoption.mockResolvedValueOnce(false);

    expect(await f.restore()).toEqual(REQUIRED);

    const retained =
      f.execution.interruptedRestorationWriteEvidence(
        predecessor.operationId, revision,
      );

    expect(retained).not.toBeNull();
    expect(retained?.predecessor).toEqual(predecessor);
    expect(retained?.original).toEqual(f.expected);
    expect(retained?.finalized).toEqual(f.stored());
    expect(retained?.current.operation?.kind)
      .toBe('SESSION_RESTORE');

    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh.generation).toBe('1');
    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('clears only the exact consumed restoration evidence', async () => {
    const f = setup();

    const revision = (
      BigInt(f.expected.context.revision) - 1n
    ).toString();

    expect(await f.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    const readEvidence = () =>
      f.execution.interruptedRestorationWriteEvidence(
        predecessor.operationId, revision,
      );

    const retained = readEvidence();

    expect(retained).not.toBeNull();

    const discard = (
      operationId = predecessor.operationId,
      originalRevision = revision,
      userId = predecessor.userId,
      sessionId = predecessor.sessionId,
      finalized = f.stored(),
    ) =>
      f.execution.discardConsumedRestorationWriteEvidence(
        operationId,
        originalRevision,
        userId,
        sessionId,
        finalized,
      );

    discard('invalid');
    expect(readEvidence()).toBe(retained);

    discard(predecessor.operationId, '999');
    expect(readEvidence()).toBe(retained);

    discard(
      predecessor.operationId,
      revision,
      'invalid',
    );
    expect(readEvidence()).toBe(retained);

    discard(
      predecessor.operationId,
      revision,
      predecessor.userId,
      'invalid',
    );
    expect(readEvidence()).toBe(retained);

    discard(
      predecessor.operationId,
      revision,
      predecessor.userId,
      predecessor.sessionId,
      f.expected,
    );
    expect(readEvidence()).toBe(retained);

    discard();
    expect(readEvidence()).toBeNull();

    discard();
    expect(readEvidence()).toBeNull();
  });

  it('restores the exact predecessor using one lock', async () => {
    const f = setup();

    expect(await f.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: f.session,
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);

    expect(f.api.restoreAcknowledgedLogin)
      .toHaveBeenCalledTimes(1);

    const args =
      f.api.restoreAcknowledgedLogin.mock.calls[0];

    expect(args[1]).toBe(f.expected.refresh.slot);
    expect(args[2]).toEqual(predecessor);
    expect(Object.isFrozen(args[2])).toBe(true);

    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.adoption).toHaveBeenCalledTimes(1);
    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh.generation).toBe('1');
  });

  it('confirms restoration after adoption changes authentication generation', async () => {
    const f = setup();

    f.adoption.mockImplementationOnce(
      async (_evidence, isCurrent, onAdopted) => {
        expect(f.lockHeld()).toBe(true);
        expect(f.authorization()).toBe(true);
        expect(isCurrent()).toBe(true);

        // Successful establishment invalidates the original
        // anonymous-generation authorization.
        f.authorization.mockReturnValue(false);

        onAdopted?.();

        expect(isCurrent()).toBe(true);

        return true;
      },
    );

    expect(await f.restore()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: f.session,
      },
    });

    expect(f.authorization()).toBe(false);
    expect(f.adoption).toHaveBeenCalledTimes(1);
    expect(f.stored().operation).toBeNull();
    expect(f.stored().refresh.generation).toBe('1');
    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('preserves metadata protection during the generation transition', async () => {
    const f = setup();

    f.adoption.mockImplementationOnce(
      async (_evidence, isCurrent) => {
        expect(isCurrent()).toBe(true);

        f.authorization.mockReturnValue(false);
        f.supersede();

        expect(isCurrent()).toBe(false);

        return false;
      },
    );

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.adoption).toHaveBeenCalledTimes(1);
    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.stored().context.revision).toBe('4');
  });

  it('does not bypass recovery authorization before adoption', async () => {
    const f = setup();

    f.api.restoreAcknowledgedLogin.mockImplementationOnce(
      () => {
        f.authorization.mockReturnValue(false);
        return of(f.session);
      },
    );

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it('rejects an invalid predecessor before preparation', async () => {
    const f = setup();

    expect(await f.restore(f.expected, {
      ...predecessor,
      operationId: 'invalid',
    })).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .not.toHaveBeenCalled();

    expect(f.api.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();
  });

  it('rejects noninitial refresh generations', async () => {
    const f = setup();

    expect(await f.restore({
      ...f.expected,
      refresh: {
        ...f.expected.refresh,
        generation: '1',
      },
    })).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .not.toHaveBeenCalled();
  });

  it('rejects superseded metadata before dispatch', async () => {
    const f = setup();

    f.supersede();

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .not.toHaveBeenCalled();

    expect(f.api.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();
  });

  it('requires authorization before preparation', async () => {
    const f = setup();

    f.authorization.mockReturnValue(false);

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .not.toHaveBeenCalled();
  });

  it('rechecks authorization before restoration dispatch', async () => {
    const f = setup();

    f.authorization
      .mockReturnValueOnce(true)
      .mockReturnValue(false);

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.api.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it.each(['userId', 'sessionId'] as const)(
    'rejects a mismatched returned %s',
    async field => {
      const f = setup();

      f.api.restoreAcknowledgedLogin.mockReturnValueOnce(
        of({
          ...f.session,
          [field]: '18000000-0000-4000-8000-000000000099',
        }),
      );

      expect(await f.restore()).toEqual(REQUIRED);

      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.adoption).not.toHaveBeenCalled();
      expect(f.stored().operation.id).toBe(ID);
    },
  );

  it('retains the marker after interrupted restoration', async () => {
    const f = setup();

    f.api.restoreAcknowledgedLogin.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.stored().operation.id).toBe(ID);
    expect(f.api.restore).not.toHaveBeenCalled();
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('does not adopt after authorization is withdrawn', async () => {
    const f = setup();

    f.api.restoreAcknowledgedLogin.mockImplementationOnce(
      () => {
        f.authorization.mockReturnValue(false);
        return of(f.session);
      },
    );

    expect(await f.restore()).toEqual(REQUIRED);

    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.api.restore).not.toHaveBeenCalled();
  });

  it('does not persist predecessor identities or credentials', async () => {
    const f = setup();

    await f.restore();

    const writes = JSON.stringify(
      f.adapter.setItem.mock.calls,
    );

    for (const value of [
      predecessor.operationId,
      predecessor.userId,
      predecessor.sessionId,
      f.session.accessToken,
    ]) {
      expect(writes).not.toContain(value);
    }
  });
});

describe('Interrupted restoration successor execution', () => {
  const predecessor = Object.freeze({
    operationId: REQUEST,
    userId: USER,
    sessionId: SESSION_ID,
  });

  function setup(committed = false) {
    const f = fixture('SESSION_RESTORE', undefined, true);

    const original = f.stored();

    const current = {
      ...original,
      context: {
        ...original.context,
        revision: committed ? '3' : '2',
      },
      operation: {
        id: ID,
        kind: 'SESSION_RESTORE',
        slot: 'b'.repeat(64),
        expiresAt: OP_EXPIRES,
      },
      refresh: {
        ...original.refresh,
        slot: committed
          ? f.session.refreshCookieSlot
          : original.refresh.slot,
        generation: committed ? '1' : '0',
      },
    };

    f.replaceStored(current);

    const response = {
      ...f.session,
      operationId: ID,
      contextExpiresAt: original.context.expiresAt,
    };

    const recoveryApi = {
      recoverRestorationSuccessor:
        vi.fn<CoordinatedAuthApiService[
          'recoverRestorationSuccessor'
        ]>(() => {
          expect(f.lockHeld()).toBe(true);
          return of(response);
        }),
    };

    f.api.status.mockReset();

    f.api.status.mockImplementation(() => {
      expect(f.lockHeld()).toBe(true);

      return of({
        outcome: 'ACKNOWLEDGED',
        contextRevision: '3',
        originalRevision: '2',
      });
    });

    const authorization = vi.fn(() => true);

    const adoption = vi.fn<LockHeldSessionAdoption>(
      async (_evidence, isCurrent) => {
        expect(f.lockHeld()).toBe(true);
        return isCurrent();
      },
    );

    const recover = () => f.lock.run(() =>
      f.execution.recoverRestorationSuccessorWithinLock(
        original,
        current,
        predecessor,
        '1',
        recoveryApi,
        authorization,
        adoption,
      ),
    );

    return {
      ...f,
      original,
      current,
      response,
      recoveryApi,
      authorization,
      adoption,
      recover,
    };
  }

  it.each([false, true])(
    'recovers the exact successor, committed=%s',
    async committed => {
      const f = setup(committed);

      expect(await f.recover()).toMatchObject({
        kind: 'COMPLETED',
        value: {
          kind: 'SESSION_FINALIZED',
          session: f.response,
        },
      });

      expect(f.locks.request).toHaveBeenCalledTimes(1);

      expect(f.recoveryApi.recoverRestorationSuccessor)
        .toHaveBeenCalledTimes(1);

      expect(f.api.status).toHaveBeenCalledTimes(1);
      expect(f.adoption).toHaveBeenCalledTimes(1);
      expect(f.stored().operation).toBeNull();
      expect(f.stored().context.revision).toBe('3');
      expect(f.stored().refresh.generation).toBe('1');

      expect(f.api.restore).not.toHaveBeenCalled();
      expect(f.api.refresh).not.toHaveBeenCalled();
      expect(f.api.acknowledge).not.toHaveBeenCalled();
      expect(f.api.prepareDurableOperation)
        .not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'retries finalized metadata after notification failure, committed=%s',
    async committed => {
      const f = setup(committed);

      f.notification.publish.mockReturnValue(false);

      expect(await f.recover()).toEqual(REQUIRED);
      expect(f.stored().operation).toBeNull();
      expect(f.adoption).not.toHaveBeenCalled();

      const retained =
        f.execution.interruptedRestorationWriteEvidence(
          predecessor.operationId, '1',
        );

      expect(retained).not.toBeNull();

      f.notification.publish.mockReturnValue(true);

      expect(await f.recover()).toMatchObject({
        kind: 'COMPLETED',
        value: { kind: 'SESSION_FINALIZED' },
      });

      expect(f.recoveryApi.recoverRestorationSuccessor)
        .toHaveBeenCalledTimes(2);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adoption).toHaveBeenCalledTimes(1);
      expect(f.api.restore).not.toHaveBeenCalled();
      expect(f.api.refresh).not.toHaveBeenCalled();
    },
  );

  it('rejects finalized retry after authorization withdrawal', async () => {
    const f = setup();

    f.notification.publish.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    f.notification.publish.mockReturnValue(true);
    f.authorization.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.recoveryApi.recoverRestorationSuccessor)
      .toHaveBeenCalledTimes(1);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects finalized retry after metadata supersession', async () => {
    const f = setup();

    f.notification.publish.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    f.notification.publish.mockReturnValue(true);
    f.supersede();

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.recoveryApi.recoverRestorationSuccessor)
      .toHaveBeenCalledTimes(1);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'recovers finalized metadata through public lock entry, committed=%s',
    async committed => {
      const f = setup(committed);

      f.notification.publish.mockReturnValue(false);

      expect(await f.recover()).toEqual(REQUIRED);
      expect(f.stored().operation).toBeNull();

      const retained =
        f.execution.interruptedRestorationWriteEvidence(
          predecessor.operationId, '1',
        );

      expect(retained).not.toBeNull();

      f.notification.publish.mockReturnValue(true);

      const selectEvidence = vi.fn(() => {
        expect(f.lockHeld()).toBe(true);

        return f.execution
          .interruptedRestorationWriteEvidence(
            predecessor.operationId, '1',
          );
      });

      const result =
        await f.execution.recoverRestorationSuccessor(
          f.lock,
          selectEvidence,
          '1',
          f.recoveryApi,
          f.authorization,
          f.adoption,
        );

      expect(result).toMatchObject({
        kind: 'COMPLETED',
        value: { kind: 'SESSION_FINALIZED' },
      });

      expect(selectEvidence).toHaveBeenCalledTimes(1);

      expect(f.recoveryApi.recoverRestorationSuccessor)
        .toHaveBeenCalledTimes(2);

      expect(f.api.status).toHaveBeenCalledTimes(2);
      expect(f.adoption).toHaveBeenCalledTimes(1);
      expect(f.locks.request).toHaveBeenCalledTimes(2);
    },
  );

  it('rejects public retry without retained evidence', async () => {
    const f = setup();

    f.notification.publish.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    const result =
      await f.execution.recoverRestorationSuccessor(
        f.lock,
        () => null,
        '1',
        f.recoveryApi,
        f.authorization,
        f.adoption,
      );

    expect(result).toEqual(REQUIRED);

    expect(f.recoveryApi.recoverRestorationSuccessor)
      .toHaveBeenCalledTimes(1);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects substituted identity at public retry entry', async () => {
    const f = setup();

    f.notification.publish.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    const result =
      await f.execution.recoverRestorationSuccessor(
        f.lock,
        () => ({
          original: f.original,
          current: f.current,
          predecessor: {
            ...predecessor,
            userId: REQUEST,
          },
        }),
        '1',
        f.recoveryApi,
        f.authorization,
        f.adoption,
      );

    expect(result).toEqual(REQUIRED);

    expect(f.recoveryApi.recoverRestorationSuccessor)
      .toHaveBeenCalledTimes(1);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects withdrawn authorization before dispatch', async () => {
    const f = setup();

    f.authorization.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.recoveryApi.recoverRestorationSuccessor)
      .not.toHaveBeenCalled();

    expect(f.adoption).not.toHaveBeenCalled();
    expect(f.stored()).toEqual(f.current);
  });

  it('preserves the marker after interrupted server recovery', async () => {
    const f = setup();

    f.recoveryApi.recoverRestorationSuccessor
      .mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.stored()).toEqual(f.current);
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it.each([
    'SESSION_COMMITTED',
    'SUPERSEDED',
    'RECOVERED',
  ] as const)(
    'rejects unconfirmed status %s',
    async outcome => {
      const f = setup();

      f.api.status.mockReturnValueOnce(of({
        outcome,
        contextRevision: '3',
        originalRevision: '2',
      }));

      expect(await f.recover()).toEqual(REQUIRED);

      expect(f.stored()).toEqual(f.current);
      expect(f.adoption).not.toHaveBeenCalled();
    },
  );

  it('rejects a substituted recovered account', async () => {
    const f = setup();

    f.recoveryApi.recoverRestorationSuccessor
      .mockReturnValueOnce(of({
        ...f.response,
        userId: REQUEST,
      }));

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.stored()).toEqual(f.current);
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects a substituted recovered session', async () => {
    const f = setup();

    f.recoveryApi.recoverRestorationSuccessor
      .mockReturnValueOnce(of({
        ...f.response,
        sessionId: REQUEST,
      }));

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.stored()).toEqual(f.current);
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects supersession during server recovery', async () => {
    const f = setup();

    f.recoveryApi.recoverRestorationSuccessor
      .mockImplementationOnce(() => {
        f.supersede();
        return of(f.response);
      });

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.stored().context.revision).toBe('4');
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('rejects expiry during server recovery', async () => {
    const f = setup();

    f.recoveryApi.recoverRestorationSuccessor
      .mockImplementationOnce(() => {
        f.expire();
        return of(f.response);
      });

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.stored()).toEqual(f.current);
    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('does not adopt after failed metadata notification', async () => {
    const f = setup();

    f.notification.publish.mockReturnValue(false);

    expect(await f.recover()).toEqual(REQUIRED);

    expect(f.adoption).not.toHaveBeenCalled();
  });

  it('supports the successful authentication generation transition', async () => {
    const f = setup();

    f.adoption.mockImplementationOnce(
      async (_evidence, isCurrent) => {
        expect(isCurrent()).toBe(true);

        f.authorization.mockReturnValue(false);

        return isCurrent();
      },
    );

    expect(await f.recover()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(f.adoption).toHaveBeenCalledTimes(1);
  });
});

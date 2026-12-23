import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type { LocalRevocationFinalizationState } from './browser-local-revocation-finalizer';

import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrowserAuthLock, BROWSER_AUTH_LOCK_NAME } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import {
  BrowserRevokedSessionReconciliation,
  type RevocationReconciliationState,
} from './browser-revoked-session-reconciliation';

import { acceptReconciledRevocationMetadata } from './browser-revocation-reconciliation.policy';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

const CONTEXT = 'a'.repeat(64);
const REFRESH = 'b'.repeat(64);
const OTHER_SLOT = 'c'.repeat(64);

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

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

const finalized = {
  ...stable,
  context: {
    ...stable.context,
    revision: '8',
  },
  refresh: null,
};

function fixture() {
  let raw = JSON.stringify(stable);
  let locked = false;
  let busy = false;
  let status = 'AUTHENTICATED';
  let generation = 10;
  let lifecycleId = 8;
  let userId = 'account-one';
  let sessionId = SESSION;
  let accessToken: string | null = EVIDENCE;

  const getItem = vi.fn(() => raw);

  const setItem = vi.fn((_key: string, value: string) => {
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
      expect(options.mode).toBe('exclusive');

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
    accessToken = null;

    return true;
  });

  const state: RevocationReconciliationState & LocalRevocationFinalizationState = {
    status: () => status,

    account: () => (status === 'AUTHENTICATED' ? { id: userId } : null),

    getGeneration: () => generation,

    getSessionLifecycleId: () => (status === 'AUTHENTICATED' ? lifecycleId : null),

    getServerSessionId: () => (status === 'AUTHENTICATED' ? sessionId : null),

    getAccessToken: () => (status === 'AUTHENTICATED' ? accessToken : null),

    getAccessTokenForLogout: () => (status === 'AUTHENTICATED' ? accessToken : null),

    finishAsAnonymous,
  };

  const api = {
    reconcileExpiredRevokedSession:
      vi.fn<CoordinatedAuthApiService['reconcileExpiredRevokedSession']>(
        (reference, refreshSlot, signedEvidence) => {
          expect(locked).toBe(true);

          expect(reference).toEqual({
            contextSlot: CONTEXT,
            contextRevision: '7',
          });

          expect(refreshSlot).toBe(REFRESH);
          expect(signedEvidence).toBe(EVIDENCE);

          return of({ contextRevision: '8' });
        },
      ),

    reconcileRevokedSession: vi.fn<CoordinatedAuthApiService['reconcileRevokedSession']>(
      (reference, signedEvidence) => {
        expect(locked).toBe(true);

        expect(reference).toEqual({
          contextSlot: CONTEXT,
          contextRevision: '7',
        });

        expect(signedEvidence).toBe(EVIDENCE);

        return of({ contextRevision: '8' });
      },
    ),
  };

  return {
    restriction,
    storage,
    lock,
    api,
    state,
    getItem,
    setItem,
    reconciliation: new BrowserRevokedSessionReconciliation(
      lock,
      storage,
      api,
      () => NOW,
      restriction,
    ),
    raw: () => raw,
    setRaw: (value: string) => {
      raw = value;
    },
    setBusy: () => {
      busy = true;
    },
    finishAsAnonymous,
    establishNewSession: () => {
      generation += 1;
      lifecycleId += 1;
      status = 'AUTHENTICATED';
      sessionId = OTHER;
      accessToken = 'new.header.signature';
    },
    setAnonymous: () => {
      status = 'ANONYMOUS';
    },
    setToken: (value: string | null) => {
      accessToken = value;
    },
    changeGeneration: () => {
      generation += 1;
    },
    changeLifecycle: () => {
      lifecycleId += 1;
    },
    changeAccount: () => {
      userId = 'account-two';
    },
    changeSession: () => {
      sessionId = OTHER;
    },
  };
}

const success = {
  kind: 'COMPLETED',
  value: {
    kind: 'REVOCATION_RECONCILED',
    sessionId: SESSION,
    originalRevision: '7',
    contextRevision: '8',
  },
};

const uncertain = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

describe('authoritative revocation metadata transition', () => {
  it('advances exactly once and clears only refresh metadata', () => {
    expect(
      acceptReconciledRevocationMetadata(stable, {
        contextRevision: '8',
      }),
    ).toEqual(finalized);
  });

  it.each(['0', '6', '7', '9', '08', '9223372036854775808', 8, null])(
    'rejects invalid reconciliation revision %#',
    (revision) => {
      expect(() =>
        acceptReconciledRevocationMetadata(stable, {
          contextRevision: revision,
        }),
      ).toThrow();
    },
  );

  it('rejects additional response fields', () => {
    expect(() =>
      acceptReconciledRevocationMetadata(stable, {
        contextRevision: '8',
        credential: 'unexpected',
      }),
    ).toThrow();
  });
});

describe('exact revoked session reconciliation workflow', () => {
  it('reconciles the originally identified session under the lock', async () => {
    const f = fixture();

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: finalized,
    });

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);

    expect(f.raw()).not.toContain(EVIDENCE);
    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('rejects a different expected session identity', async () => {
    const f = fixture();

    expect(await f.reconciliation.run(f.state, OTHER)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it('rejects an anonymous local state', async () => {
    const f = fixture();
    f.setAnonymous();

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NOT_ELIGIBLE' },
    });

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it.each([null, '', 'invalid'])(
    'never reconciles with missing or malformed access evidence %#',
    async (token) => {
      const f = fixture();
      f.setToken(token);

      expect(await f.reconciliation.run(f.state, SESSION)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'NOT_ELIGIBLE' },
      });

      expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
    },
  );

  it('does not reconcile without acquiring the browser lock', async () => {
    const f = fixture();
    f.setBusy();

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual({ kind: 'BUSY' });

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it('does not bypass an existing logout preparation', async () => {
    const f = fixture();

    expect(f.storage.beginLogout(stable, OTHER)).toBe('SAVED');

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it('does not bypass an unresolved ordinary operation', async () => {
    const f = fixture();

    f.setRaw(
      JSON.stringify({
        ...stable,
        operation: {
          id: OTHER,
          kind: 'EMAIL_LOGIN',
          slot: OTHER_SLOT,
          expiresAt: '2026-12-20T12:00:00.000Z',
        },
      }),
    );

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it('requires retained refresh metadata', async () => {
    const f = fixture();

    f.setRaw(
      JSON.stringify({
        ...stable,
        refresh: null,
      }),
    );

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it('does not reconcile an expired context', async () => {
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

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();
  });

  it.each([401, 403, 409, 429, 503])('retains original metadata after HTTP %i', async (status) => {
    const f = fixture();
    const original = f.raw();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status })));

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.raw()).toBe(original);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });

  it('supports explicit original-revision retry', async () => {
    const f = fixture();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(2);
  });

  it.each(['generation', 'lifecycle', 'account', 'session'])(
    'preserves changed %s during reconciliation',
    async (change) => {
      const f = fixture();
      const original = f.raw();

      f.api.reconcileRevokedSession.mockImplementationOnce(() => {
        switch (change) {
          case 'generation':
            f.changeGeneration();
            break;
          case 'lifecycle':
            f.changeLifecycle();
            break;
          case 'account':
            f.changeAccount();
            break;
          case 'session':
            f.changeSession();
            break;
        }

        return of({ contextRevision: '8' });
      });

      expect(await f.reconciliation.run(f.state, SESSION)).toEqual({
        kind: 'COMPLETED',
        value: { kind: 'SUPERSEDED' },
      });

      expect(f.raw()).toBe(original);
      expect(f.setItem).not.toHaveBeenCalled();
      expect(f.state.status()).toBe('AUTHENTICATED');
    },
  );

  it('does not overwrite newer durable session metadata', async () => {
    const f = fixture();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
      refresh: {
        ...stable.refresh,
        slot: OTHER_SLOT,
      },
    });

    f.api.reconcileRevokedSession.mockImplementationOnce(() => {
      f.setRaw(newer);
      return of({ contextRevision: '8' });
    });

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('rejects retargeting an interrupted attempt to newer metadata', async () => {
    const f = fixture();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    await f.reconciliation.run(f.state, SESSION);

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
    });

    f.setRaw(newer);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });

  it('rejects retry with a changed lifecycle', async () => {
    const f = fixture();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status: 503 })));

    await f.reconciliation.run(f.state, SESSION);

    f.changeLifecycle();

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });

  it('preserves metadata after an invalid revision response', async () => {
    const f = fixture();
    const original = f.raw();

    f.api.reconcileRevokedSession.mockReturnValueOnce(of({ contextRevision: '9' }));

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.raw()).toBe(original);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('supports retry after failed local persistence', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage write unconfirmed');
    });

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(2);
  });

  it('verifies a saved but unconfirmed final snapshot without another request', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce((_key, value) => {
      f.setRaw(value);

      f.getItem.mockImplementationOnce(() => {
        throw new Error('Read-back unavailable');
      });
    });

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });

  it('does not repeat reconciliation after verified finalization', async () => {
    const f = fixture();

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(success);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a previous receipt after newer metadata appears', async () => {
    const f = fixture();

    await f.reconciliation.run(f.state, SESSION);

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '10',
      },
    });

    f.setRaw(newer);

    expect(await f.reconciliation.run(f.state, SESSION)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);

    expect(f.api.reconcileRevokedSession).toHaveBeenCalledTimes(1);
  });
});

describe('exact reconciled session local finalization', () => {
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

  async function reconciled() {
    const f = fixture();

    expect(await f.reconciliation.run(f.state, SESSION)).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'REVOCATION_RECONCILED' },
    });

    return f;
  }

  const finalize = (f: ReturnType<typeof fixture>) =>
    f.reconciliation.finalizeReconciled(f.state, SESSION, '7');

  it('clears only the exact reconciled original session', async () => {
    const f = await reconciled();

    expect(await finalize(f)).toEqual(success);

    expect(f.finishAsAnonymous).toHaveBeenCalledExactlyOnceWith(10);

    expect(f.state.getGeneration()).toBe(11);
    expect(f.state.status()).toBe('ANONYMOUS');
    expect(f.state.account()).toBeNull();
    expect(f.state.getServerSessionId()).toBeNull();
    expect(f.state.getAccessToken()).toBeNull();
    expect(f.state.getAccessTokenForLogout()).toBeNull();
  });

  it('requires verified reconciliation evidence', async () => {
    const f = fixture();

    expect(await finalize(f)).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear after a reconciliation HTTP conflict', async () => {
    const f = fixture();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    await f.reconciliation.run(f.state, SESSION);

    expect(await finalize(f)).toEqual(uncertain);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('requires the exact original session identifier', async () => {
    const f = await reconciled();

    expect(await f.reconciliation.finalizeReconciled(f.state, OTHER, '7')).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('requires the exact original revision', async () => {
    const f = await reconciled();

    expect(await f.reconciliation.finalizeReconciled(f.state, SESSION, '8')).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it.each(['generation', 'lifecycle', 'session', 'account'])(
    'preserves superseding %s after reconciliation',
    async (change) => {
      const f = await reconciled();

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
    },
  );

  it('preserves independently established newer credentials', async () => {
    const f = await reconciled();

    f.establishNewSession();

    expect(await finalize(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.state.getServerSessionId()).toBe(OTHER);

    expect(f.state.getAccessToken()).toBe('new.header.signature');

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear over newer coordination metadata', async () => {
    const f = await reconciled();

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

  it('requires the acknowledged local snapshot to be persisted', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Storage write unavailable');
    });

    await f.reconciliation.run(f.state, SESSION);

    expect(await finalize(f)).toEqual(uncertain);

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear without holding the browser lock', async () => {
    const f = await reconciled();

    f.setBusy();

    expect(await finalize(f)).toEqual({
      kind: 'BUSY',
    });

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not clear twice on exact finalization retry', async () => {
    const f = await reconciled();

    expect(await finalize(f)).toEqual(success);
    expect(await finalize(f)).toEqual(success);

    expect(f.finishAsAnonymous).toHaveBeenCalledTimes(1);
  });

  it('does not reuse completed proof for another authenticated session', async () => {
    const f = await reconciled();

    expect(await finalize(f)).toEqual(success);

    f.establishNewSession();

    expect(await finalize(f)).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'SUPERSEDED' },
    });

    expect(f.finishAsAnonymous).toHaveBeenCalledTimes(1);
    expect(f.state.getServerSessionId()).toBe(OTHER);
    expect(f.state.status()).toBe('AUTHENTICATED');
  });
});

describe('revocation reconciliation restriction integration', () => {
  it('releases only after verified local finalization', async () => {
    const f = fixture();

    await f.reconciliation.run(f.state, SESSION);

    expect(f.restriction.required()).toBe(true);

    expect(await f.reconciliation.finalizeReconciled(f.state, SESSION, '7')).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'LOGGED_OUT' },
    });

    expect(f.restriction.required()).toBe(false);
  });

  it('retains restriction after uncertain reconciliation', async () => {
    const f = fixture();

    f.api.reconcileRevokedSession.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    await f.reconciliation.run(f.state, SESSION);

    expect(f.restriction.required()).toBe(true);
  });

  it('does not replace unrelated logout ownership', async () => {
    const f = fixture();

    f.restriction.claim({
      kind: 'LOGOUT',
      generation: 10,
      lifecycleId: 8,
      userId: 'account-one',
      sessionId: SESSION,
      contextSlot: CONTEXT,
      originalRevision: '7',
      requestId: OTHER,
    });

    await f.reconciliation.run(f.state, SESSION);

    expect(f.api.reconcileRevokedSession).not.toHaveBeenCalled();

    expect(f.restriction.required()).toBe(true);
  });

  it('preserves restriction when local target is superseded', async () => {
    const f = fixture();

    await f.reconciliation.run(f.state, SESSION);

    f.establishNewSession();

    await f.reconciliation.finalizeReconciled(f.state, SESSION, '7');

    expect(f.restriction.required()).toBe(true);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.state.getServerSessionId()).toBe(OTHER);
  });
});


describe('restricted expired-session reconciliation', () => {
  function expiredFixture() {
    const f = fixture();

    vi.spyOn(f.state, 'getAccessToken')
      .mockReturnValue(null);

    const startup =
      f.restriction.beginStartupInspection(() => 1n);

    expect(
      f.restriction.confirmStartupInspection(startup),
    ).toBe(true);

    expect(
      f.restriction.canInspectCurrentStartup(),
    ).toBe(true);

    return f;
  }

  type Fixture = ReturnType<typeof expiredFixture>;

  function snapshot(f: Fixture) {
    const stored = f.storage.read();

    if (stored.kind !== 'AVAILABLE') {
      throw new Error('Expected available metadata.');
    }

    return stored.metadata;
  }

  const automatic = (
    f: Fixture,
    original = snapshot(f),
    evidence = EVIDENCE,
    current: () => boolean = () => true,
  ) =>
    f.lock.run(() =>
      f.reconciliation.reconcileAndFinalizeAfterInspectionLocked(
        f.state,
        SESSION,
        original,
        () => true,
        current,
        evidence,
      ),
    );

  function noRequest(f: Fixture) {
    expect(
      f.api.reconcileRevokedSession,
    ).not.toHaveBeenCalled();

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).not.toHaveBeenCalled();

    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
  }

  it('finalizes the exact revoked session using restricted transport', async () => {
    const f = expiredFixture();

    expect(await automatic(f)).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGGED_OUT',
        sessionId: SESSION,
      },
    });

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).toHaveBeenCalledExactlyOnceWith(
      {
        contextSlot: CONTEXT,
        contextRevision: '7',
      },
      REFRESH,
      EVIDENCE,
    );

    expect(
      f.api.reconcileRevokedSession,
    ).not.toHaveBeenCalled();

    expect(f.storage.read()).toEqual({
      kind: 'AVAILABLE',
      metadata: finalized,
    });

    expect(
      f.finishAsAnonymous,
    ).toHaveBeenCalledExactlyOnceWith(10);

    expect(f.state.status()).toBe('ANONYMOUS');
    expect(f.restriction.required()).toBe(false);
    expect(f.raw()).not.toContain(EVIDENCE);
  });

  it('does not initiate unrestricted manual recovery with expired evidence', async () => {
    const f = expiredFixture();
    const original = f.raw();

    await f.reconciliation.run(f.state, SESSION);

    noRequest(f);

    expect(f.raw()).toBe(original);
  });

  it('rejects mismatched retained access evidence', async () => {
    const f = expiredFixture();

    await automatic(
      f,
      snapshot(f),
      'different.header.signature',
    );

    noRequest(f);
  });

  it('does not use expired transport when normal access is available', async () => {
    const f = expiredFixture();

    vi.mocked(f.state.getAccessToken)
      .mockReturnValue(EVIDENCE);

    await automatic(f);

    noRequest(f);
  });

  it('does not bypass an unresolved durable logout preparation', async () => {
    const f = expiredFixture();
    const original = snapshot(f);

    expect(
      f.storage.beginLogout(original, OTHER),
    ).toBe('SAVED');

    const pending = f.raw();

    await automatic(f, original);

    noRequest(f);

    expect(f.raw()).toBe(pending);
  });

  it('rejects a superseded browser metadata snapshot', async () => {
    const f = expiredFixture();

    const original = snapshot(f);

    f.setRaw(JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '9',
      },
    }));

    const newer = f.raw();

    await automatic(f, original);

    noRequest(f);

    expect(f.raw()).toBe(newer);
  });

  it('requires an exact retained refresh reference', async () => {
    const f = expiredFixture();

    f.setRaw(JSON.stringify({
      ...stable,
      refresh: null,
    }));

    await automatic(f);

    noRequest(f);
  });

  it('rejects superseded automatic inspection ownership', async () => {
    const f = expiredFixture();

    await automatic(
      f,
      snapshot(f),
      EVIDENCE,
      () => false,
    );

    noRequest(f);
  });

  it('retries an exact restricted attempt after a lost response', async () => {
    const f = expiredFixture();

    const original = f.raw();

    f.api.reconcileExpiredRevokedSession
      .mockReturnValueOnce(
        throwError(() => ({ status: 503 })),
      );

    expect(await automatic(f)).toEqual(uncertain);

    expect(f.raw()).toBe(original);
    expect(f.restriction.required()).toBe(true);

    expect(
      f.finishAsAnonymous,
    ).not.toHaveBeenCalled();

    expect(
      await f.reconciliation.run(f.state, SESSION),
    ).toEqual(success);

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).toHaveBeenCalledTimes(2);

    expect(
      f.api.reconcileRevokedSession,
    ).not.toHaveBeenCalled();

    expect(
      await f.reconciliation.finalizeReconciled(
        f.state,
        SESSION,
        '7',
      ),
    ).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGGED_OUT',
        sessionId: SESSION,
      },
    });

    expect(f.restriction.required()).toBe(false);
    expect(f.state.status()).toBe('ANONYMOUS');
  });

  it('preserves local metadata if retained access evidence changes', async () => {
    const f = expiredFixture();
    const original = f.raw();

    f.api.reconcileExpiredRevokedSession
      .mockImplementationOnce(() => {
        f.setToken('different.header.signature');

        return of({ contextRevision: '8' });
      });

    await automatic(f);

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).toHaveBeenCalledTimes(1);

    expect(f.raw()).toBe(original);
    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });

  it('preserves a newer authenticated session after the request begins', async () => {
    const f = expiredFixture();
    const original = f.raw();

    f.api.reconcileExpiredRevokedSession
      .mockImplementationOnce(() => {
        f.establishNewSession();

        return of({ contextRevision: '8' });
      });

    await automatic(f);

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).toHaveBeenCalledTimes(1);

    expect(f.raw()).toBe(original);
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.state.getServerSessionId()).toBe(OTHER);
    expect(f.state.status()).toBe('AUTHENTICATED');
  });

  it('rejects an unexpected authoritative revision', async () => {
    const f = expiredFixture();
    const original = f.raw();

    f.api.reconcileExpiredRevokedSession
      .mockReturnValueOnce(
        of({ contextRevision: '9' }),
      );

    expect(await automatic(f)).toEqual(uncertain);

    expect(
      f.api.reconcileExpiredRevokedSession,
    ).toHaveBeenCalledTimes(1);

    expect(f.raw()).toBe(original);
    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.restriction.required()).toBe(true);
  });
});

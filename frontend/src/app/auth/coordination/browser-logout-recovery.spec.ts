import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrowserAuthLock, BROWSER_AUTH_LOCK_NAME } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import { BrowserLogoutRecovery } from './browser-logout-recovery';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

const CONTEXT = 'a'.repeat(64);
const REFRESH = 'b'.repeat(64);
const OPERATION_SLOT = 'c'.repeat(64);

const REQUEST = '11111111-1111-4111-8111-111111111111';
const OPERATION = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');

const EXPIRY = '2026-12-20T12:00:00.000Z';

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

const preparationStatus = {
  requestId: REQUEST,
  outcome: 'ABANDONABLE' as const,
  operationId: OPERATION,
  expiresAt: EXPIRY,
};

const committedStatus = {
  operationId: OPERATION,
  outcome: 'LOGOUT_COMMITTED' as const,
  originalRevision: '7',
  contextRevision: '8',
};

function fixture(phase: 'stable' | 'preparation' | 'operation' = 'preparation') {
  let raw: string | null = JSON.stringify(stable);
  let locked = false;
  let busy = false;

  const setItem = vi.fn((_key: string, value: string) => {
    raw = value;
  });

  const restriction = new BrowserRevocationRestriction();

  if (phase !== 'stable') {
    restriction.claim({
      kind: 'LOGOUT',
      generation: 10,
      lifecycleId: 8,
      userId: 'account-one',
      sessionId: OTHER,
      contextSlot: CONTEXT,
      originalRevision: '7',
      requestId: REQUEST,
    });
  }

  const storage = new BrowserCoordinationStorage({
    getItem: () => raw,
    setItem,
  });

  if (phase !== 'stable') {
    expect(storage.beginLogout(stable, REQUEST)).toBe('SAVED');
  }

  if (phase === 'operation') {
    const marker = storage.readLogout();

    if (marker.kind !== 'AVAILABLE') {
      throw new Error('Missing marker');
    }

    expect(
      storage.attachLogout(marker.metadata, {
        requestId: REQUEST,
        operationId: OPERATION,
        kind: 'SESSION_LOGOUT',
        operationSlot: OPERATION_SLOT,
        expiresAt: EXPIRY,
      }),
    ).toBe('SAVED');
  }

  setItem.mockClear();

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
        return await callback({ name, mode: 'exclusive' });
      } finally {
        locked = false;
      }
    },
  } as unknown as LockManager);

  const api = {
    logoutPreparationStatus: vi.fn<CoordinatedAuthApiService['logoutPreparationStatus']>(
      (_reference, requestId) => {
        expect(locked).toBe(true);
        expect(requestId).toBe(REQUEST);
        return of(preparationStatus);
      },
    ),

    cancelLogoutPreparation: vi.fn<CoordinatedAuthApiService['cancelLogoutPreparation']>(
      (_reference, requestId) => {
        expect(locked).toBe(true);
        expect(requestId).toBe(REQUEST);

        return of({
          requestId: REQUEST,
          cancelled: true as const,
        });
      },
    ),

    logoutStatus: vi.fn<CoordinatedAuthApiService['logoutStatus']>((reference, operationId) => {
      expect(locked).toBe(true);
      expect(reference.contextRevision).toBe('7');
      expect(reference.operationSlot).toBe(OPERATION_SLOT);
      expect(operationId).toBe(OPERATION);

      return of(committedStatus);
    }),
  };

  return {
    restriction,
    storage,
    api,
    recovery: new BrowserLogoutRecovery(lock, storage, api, () => NOW, restriction),
    setItem,
    raw: () => raw,
    setRaw: (value: string | null) => {
      raw = value;
    },
    setBusy: () => {
      busy = true;
    },
  };
}

const uncertain = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

describe('interrupted coordinated logout recovery', () => {
  it('discovers an abandonable preparation without mutation', async () => {
    const f = fixture();
    const before = f.raw();

    expect(await f.recovery.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'PREPARATION_ABANDONABLE',
        requestId: REQUEST,
        operationId: OPERATION,
        expiresAt: EXPIRY,
      },
    });

    expect(f.raw()).toBe(before);
    expect(f.setItem).not.toHaveBeenCalled();
    expect(f.api.cancelLogoutPreparation).not.toHaveBeenCalled();
    expect(f.api.logoutStatus).not.toHaveBeenCalled();
  });

  it.each(['NOT_RECORDED', 'CANCELLED'] as const)(
    'retains metadata after preparation status %s',
    async (outcome) => {
      const f = fixture();
      const before = f.raw();

      f.api.logoutPreparationStatus.mockReturnValueOnce(of({ requestId: REQUEST, outcome }));

      expect(await f.recovery.inspect()).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: outcome === 'NOT_RECORDED' ? 'PREPARATION_NOT_RECORDED' : 'PREPARATION_CANCELLED',
          requestId: REQUEST,
        },
      });

      expect(f.raw()).toBe(before);
      expect(f.setItem).not.toHaveBeenCalled();
    },
  );

  it.each(['ABANDONABLE', 'NOT_RECORDED', 'CANCELLED'] as const)(
    'requires explicit exact cancellation for %s',
    async (outcome) => {
      const f = fixture();

      if (outcome !== 'ABANDONABLE') {
        f.api.logoutPreparationStatus.mockReturnValueOnce(of({ requestId: REQUEST, outcome }));
      }

      expect(await f.recovery.cancelPreparation(REQUEST)).toEqual({
        kind: 'COMPLETED',
        value: {
          kind: 'CANCELLATION_CONFIRMED',
          requestId: REQUEST,
        },
      });

      expect(f.storage.read()).toEqual({
        kind: 'AVAILABLE',
        metadata: stable,
      });

      expect(f.api.logoutPreparationStatus).toHaveBeenCalledTimes(1);

      expect(f.api.cancelLogoutPreparation).toHaveBeenCalledTimes(1);
    },
  );

  it('does not cancel a different request', async () => {
    const f = fixture();
    const before = f.raw();

    expect(await f.recovery.cancelPreparation(OTHER)).toEqual(uncertain);

    expect(f.raw()).toBe(before);
    expect(f.api.logoutPreparationStatus).not.toHaveBeenCalled();

    expect(f.api.cancelLogoutPreparation).not.toHaveBeenCalled();
  });

  it('does not cancel an attached operation as a preparation', async () => {
    const f = fixture('operation');
    const before = f.raw();

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(before);
    expect(f.api.cancelLogoutPreparation).not.toHaveBeenCalled();
  });

  it('reports committed logout without clearing metadata', async () => {
    const f = fixture('operation');
    const before = f.raw();

    expect(await f.recovery.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'LOGOUT_COMMITTED',
        operationId: OPERATION,
        originalRevision: '7',
        contextRevision: '8',
      },
    });

    expect(f.raw()).toBe(before);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('reports pending logout without execution or clearing', async () => {
    const f = fixture('operation');
    const before = f.raw();

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        ...committedStatus,
        outcome: 'PENDING',
        contextRevision: '7',
      }),
    );

    expect(await f.recovery.inspect()).toEqual({
      kind: 'COMPLETED',
      value: {
        kind: 'PENDING',
        operationId: OPERATION,
        originalRevision: '7',
        contextRevision: '7',
      },
    });

    expect(f.raw()).toBe(before);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each([401, 403, 409, 429, 503])('retains logout operation after HTTP %i', async (status) => {
    const f = fixture('operation');
    const before = f.raw();

    f.api.logoutStatus.mockReturnValueOnce(throwError(() => ({ status })));

    expect(await f.recovery.inspect()).toEqual(uncertain);

    expect(f.raw()).toBe(before);
    expect(f.api.logoutStatus).toHaveBeenCalledTimes(1);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each([401, 409, 503])('retains preparation after cancellation HTTP %i', async (status) => {
    const f = fixture();
    const before = f.raw();

    f.api.cancelLogoutPreparation.mockReturnValueOnce(throwError(() => ({ status })));

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(before);
    expect(f.api.cancelLogoutPreparation).toHaveBeenCalledTimes(1);
  });

  it('does not cancel after an uncertain preparation status', async () => {
    const f = fixture();
    const before = f.raw();

    f.api.logoutPreparationStatus.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(before);
    expect(f.api.cancelLogoutPreparation).not.toHaveBeenCalled();
  });

  it('rejects a mismatched cancellation response', async () => {
    const f = fixture();
    const before = f.raw();

    f.api.cancelLogoutPreparation.mockReturnValueOnce(of({ requestId: OTHER, cancelled: true }));

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(before);
  });

  it('rejects a mismatched committed operation response', async () => {
    const f = fixture('operation');
    const before = f.raw();

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        ...committedStatus,
        operationId: OTHER,
      }),
    );

    expect(await f.recovery.inspect()).toEqual(uncertain);

    expect(f.raw()).toBe(before);
  });

  it('rejects an invalid committed revision', async () => {
    const f = fixture('operation');

    f.api.logoutStatus.mockReturnValueOnce(
      of({
        ...committedStatus,
        contextRevision: '9',
      }),
    );

    expect(await f.recovery.inspect()).toEqual(uncertain);

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not overwrite newer metadata during status discovery', async () => {
    const f = fixture();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '8',
      },
    });

    f.api.logoutPreparationStatus.mockImplementationOnce(() => {
      f.setRaw(newer);
      return of(preparationStatus);
    });

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);
    expect(f.api.cancelLogoutPreparation).not.toHaveBeenCalled();
  });

  it('does not overwrite newer metadata during cancellation', async () => {
    const f = fixture();

    const newer = JSON.stringify({
      ...stable,
      context: {
        ...stable.context,
        revision: '8',
      },
    });

    f.api.cancelLogoutPreparation.mockImplementationOnce(() => {
      f.setRaw(newer);

      return of({
        requestId: REQUEST,
        cancelled: true as const,
      });
    });

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.raw()).toBe(newer);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('retains uncertainty after a failed local cancellation write', async () => {
    const f = fixture();

    f.setItem.mockImplementationOnce(() => {
      throw new Error('Unconfirmed storage write');
    });

    expect(await f.recovery.cancelPreparation(REQUEST)).toEqual(uncertain);

    expect(f.storage.readLogout().kind).toBe('AVAILABLE');
  });

  it('does not access the API without the browser lock', async () => {
    const f = fixture();
    f.setBusy();

    expect(await f.recovery.inspect()).toEqual({
      kind: 'BUSY',
    });

    expect(f.api.logoutPreparationStatus).not.toHaveBeenCalled();
  });

  it('reports ordinary metadata as no local logout only', async () => {
    const f = fixture('stable');

    expect(await f.recovery.inspect()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NO_LOCAL_LOGOUT' },
    });

    expect(f.api.logoutStatus).not.toHaveBeenCalled();
  });

  it('reports empty storage as no local logout only', async () => {
    const f = fixture();
    f.setRaw(null);

    expect(await f.recovery.inspect()).toEqual({
      kind: 'COMPLETED',
      value: { kind: 'NO_LOCAL_LOGOUT' },
    });
  });

  it('retains uncertainty with invalid storage', async () => {
    const f = fixture();
    f.setRaw('invalid');

    expect(await f.recovery.inspect()).toEqual(uncertain);

    expect(f.setItem).not.toHaveBeenCalled();
  });
});

describe('logout preparation cancellation restriction integration', () => {
  it('releases restriction after exact verified cancellation', async () => {
    const f = fixture();

    expect(f.restriction.required()).toBe(true);

    expect(await f.recovery.cancelPreparation(REQUEST)).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'CANCELLATION_CONFIRMED' },
    });

    expect(f.restriction.required()).toBe(false);
  });

  it('retains restriction after uncertain cancellation', async () => {
    const f = fixture();

    f.api.cancelLogoutPreparation.mockReturnValueOnce(throwError(() => ({ status: 409 })));

    await f.recovery.cancelPreparation(REQUEST);

    expect(f.restriction.required()).toBe(true);
  });

  it('retains restriction after read-only committed status', async () => {
    const f = fixture('operation');

    await f.recovery.inspect();

    expect(f.restriction.required()).toBe(true);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';

import type { BrowserAuthLock } from './browser-auth-lock';
import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import {
  acceptCancelledLogoutPreparationMetadata,
  beginLogoutPreparationMetadata,
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
  type BrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

import { BrowserLogoutRecovery } from './browser-logout-recovery';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

const requestId = '11111111-1111-4111-8111-111111111111';

const otherRequestId = '22222222-2222-4222-8222-222222222222';

const now = Date.parse('2026-12-19T12:00:00.000Z');

const response = Object.freeze({
  requestId,
  cancelled: true as const,
});

function fixture() {
  const stable = parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '7',
      expiresAt: '2026-12-20T12:00:00.000Z',
    },
    preparation: null,
    operation: null,
    refresh: {
      slot: 'b'.repeat(64),
      generation: '4',
      expiresAt: '2026-12-20T12:00:00.000Z',
    },
  });

  const original = beginLogoutPreparationMetadata(stable, requestId);

  const candidate = acceptCancelledLogoutPreparationMetadata(original, response);

  let metadata: BrowserCoordinationMetadata | BrowserLogoutMetadata = original;

  let unavailable = false;

  const write = vi.fn(() => {
    metadata = candidate;
    return 'SAVED';
  });

  const storage = {
    read: vi.fn(() => {
      if (unavailable) {
        return { kind: 'UNAVAILABLE' };
      }

      if (metadata === original) {
        return { kind: 'INVALID' };
      }

      return {
        kind: 'AVAILABLE',
        metadata,
      };
    }),

    readLogout: vi.fn(() => {
      if (metadata !== original) {
        return { kind: 'INVALID' };
      }

      return {
        kind: 'AVAILABLE',
        metadata: original,
      };
    }),

    cancelLogoutPreparation: write,
  } as unknown as BrowserCoordinationStorage;

  const lock = {
    run: async <T>(action: () => Promise<T>) => ({
      kind: 'COMPLETED' as const,
      value: await action(),
    }),
  } as unknown as BrowserAuthLock;

  const status = vi.fn(() =>
    of({
      requestId,
      outcome: 'NOT_RECORDED' as const,
    }),
  );

  const cancel = vi.fn(() => of(response));

  const api = {
    logoutPreparationStatus: status,
    cancelLogoutPreparation: cancel,
    logoutStatus: vi.fn(),
  } as unknown as ConstructorParameters<typeof BrowserLogoutRecovery>[2];

  const restriction = new BrowserRevocationRestriction();

  const owner = {
    kind: 'LOGOUT' as const,
    generation: 7,
    lifecycleId: 9,
    userId: 'user-1',
    sessionId: '33333333-3333-4333-8333-333333333333',
    contextSlot: original.context.slot,
    originalRevision: original.context.revision,
    requestId,
  };

  restriction.claim(owner);

  const createRecovery = () =>
    new BrowserLogoutRecovery(lock, storage, api, () => now, restriction);

  return {
    recovery: createRecovery(),
    createRecovery,
    restriction,
    owner,
    original,
    candidate,
    status,
    cancel,
    write,
    setUnavailable: (value: boolean) => {
      unavailable = value;
    },
    setMetadata: (value: BrowserCoordinationMetadata | BrowserLogoutMetadata) => {
      metadata = value;
    },
  };
}

const unconfirmed = {
  kind: 'COMPLETED',
  value: { kind: 'UNCONFIRMED' },
};

const confirmed = {
  kind: 'COMPLETED',
  value: {
    kind: 'CANCELLATION_CONFIRMED',
    requestId,
  },
};

describe('Verified cancellation persistence recovery', () => {
  it('recovers a successful write reported as uncertain', async () => {
    const f = fixture();

    f.write.mockImplementationOnce(() => {
      f.setMetadata(f.candidate);
      return 'UNCONFIRMED';
    });

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    expect(f.status).toHaveBeenCalledTimes(1);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.restriction.required()).toBe(false);
  });

  it('recovers a saved cancellation after a failed confirming read', async () => {
    const f = fixture();

    f.write.mockImplementationOnce(() => {
      f.setMetadata(f.candidate);
      f.setUnavailable(true);
      return 'SAVED';
    });

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);

    f.setUnavailable(false);

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.restriction.required()).toBe(false);
  });

  it('explicitly retries only the unchanged local marker write', async () => {
    const f = fixture();

    f.write.mockReturnValueOnce('UNCONFIRMED');

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    expect(f.status).toHaveBeenCalledTimes(1);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(f.restriction.required()).toBe(false);
  });

  it('does not authorize a substituted request identity', async () => {
    const f = fixture();

    f.write.mockImplementationOnce(() => {
      f.setMetadata(f.candidate);
      return 'UNCONFIRMED';
    });

    await f.recovery.cancelPreparation(requestId);

    expect(await f.recovery.cancelPreparation(otherRequestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite newer authoritative metadata', async () => {
    const f = fixture();

    f.write.mockReturnValueOnce('UNCONFIRMED');

    await f.recovery.cancelPreparation(requestId);

    f.setMetadata(
      parseBrowserCoordinationMetadata({
        ...f.candidate,
        context: {
          ...f.candidate.context,
          revision: '8',
        },
      }),
    );

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it('does not reconstruct confirmation in a new recovery instance', async () => {
    const f = fixture();

    f.write.mockImplementationOnce(() => {
      f.setMetadata(f.candidate);
      return 'UNCONFIRMED';
    });

    await f.recovery.cancelPreparation(requestId);

    expect(await f.createRecovery().cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);
    expect(f.cancel).toHaveBeenCalledTimes(1);
  });

  it('does not release an unrelated subsequent recovery owner', async () => {
    const f = fixture();

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    f.restriction.claim({
      ...f.owner,
      requestId: otherRequestId,
    });

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    expect(f.restriction.required()).toBe(true);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it('does not create a verified receipt from an HTTP failure', async () => {
    const f = fixture();

    f.cancel.mockReturnValueOnce(throwError(() => new Error('Unconfirmed cancellation')));

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(unconfirmed);

    expect(f.restriction.required()).toBe(true);
    expect(f.write).not.toHaveBeenCalled();

    expect(await f.recovery.cancelPreparation(requestId)).toEqual(confirmed);

    expect(f.status).toHaveBeenCalledTimes(2);
    expect(f.cancel).toHaveBeenCalledTimes(2);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
});

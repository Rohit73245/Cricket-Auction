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
  BrowserGoogleChallengeExecution,
} from './browser-google-challenge-execution';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

const ID = '18000000-0000-4000-8000-000000000001';
const REQUEST = '18000000-0000-4000-8000-000000000002';

const CREATED = '2026-12-15T00:00:00.000Z';
const EXPIRES = '2027-01-14T00:00:00.000Z';
const OP_EXPIRES = '2026-12-16T00:00:00.000Z';

const REQUIRED = {
  kind: 'COMPLETED',
  value: { kind: 'RECOVERY_REQUIRED' },
};

const NONCE = 'A'.repeat(43);
const CHALLENGE_SLOT = 'e'.repeat(64);
const CHALLENGE_EXPIRES = '2026-12-15T00:05:00.000Z';

function fixture() {
  const kind = 'GOOGLE_CHALLENGE' as const;
  const rotation = true;

  const challenge = {
    operationId: ID,
    challengeSlot: CHALLENGE_SLOT,
    nonce: NONCE,
    expiresAt: CHALLENGE_EXPIRES,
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
      generation: '7',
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
    issueGoogleChallenge:
      vi.fn<CoordinatedAuthApiService['issueGoogleChallenge']>(
        () => {
          expect(held).toBe(true);
          return of(challenge);
        },
      ),
    acknowledgeGoogleChallenge:
      vi.fn<CoordinatedAuthApiService['acknowledgeGoogleChallenge']>(
        () => {
          expect(held).toBe(true);
          return of({ acknowledged: true });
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

  const execution = new BrowserGoogleChallengeExecution(
    preparation,
    storage,
    notification,
    api,
    () => now,
  );

  return {
    api, execution, adapter, locks, challenge, notification,
    stored: () => JSON.parse(raw),
    issue: () => execution.issue(),
    close: () => { available = false; },
    expire: () => {
      now = Date.parse(CHALLENGE_EXPIRES);
    },
    change: (value: string) => { raw = value; },
  };
}

describe('lock-held Google challenge execution', () => {
  it('issues and acknowledges using one exclusive lock', async () => {
    const f = fixture();

    expect(await f.issue()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'CHALLENGE_AVAILABLE',
        contextSlot: 'a'.repeat(64),
        contextRevision: '2',
        challengeSlot: CHALLENGE_SLOT,
        nonce: NONCE,
        expiresAt: CHALLENGE_EXPIRES,
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.issueGoogleChallenge).toHaveBeenCalledTimes(1);
    expect(f.api.acknowledgeGoogleChallenge).toHaveBeenCalledTimes(1);
    expect(f.stored().operation).toBeNull();
  });

  it('preserves existing refresh metadata', async () => {
    const f = fixture();
    const previous = f.stored().refresh;

    await f.issue();

    expect(f.stored().refresh).toEqual(previous);
    expect(f.stored().context.revision).toBe('2');
  });

  it('never persists the nonce or challenge slot', async () => {
    const f = fixture();

    await f.issue();

    const writes = JSON.stringify(f.adapter.setItem.mock.calls);

    expect(writes).not.toContain(NONCE);
    expect(writes).not.toContain(CHALLENGE_SLOT);
  });

  it('acknowledges the exact issued challenge', async () => {
    const f = fixture();

    await f.issue();

    expect(
      f.api.acknowledgeGoogleChallenge,
    ).toHaveBeenCalledExactlyOnceWith({
      contextSlot: 'a'.repeat(64),
      contextRevision: '2',
      operationSlot: 'b'.repeat(64),
    }, CHALLENGE_SLOT);
  });

  it('rejects a different operation identifier', async () => {
    const f = fixture();

    f.api.issueGoogleChallenge.mockReturnValueOnce(of({
      ...f.challenge,
      operationId: REQUEST,
    }));

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.acknowledgeGoogleChallenge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(ID);
  });

  it.each(['a', 'b', 'd'])(
    'rejects challenge slot collision with %s',
    async character => {
      const f = fixture();

      f.api.issueGoogleChallenge.mockReturnValueOnce(of({
        ...f.challenge,
        challengeSlot: character.repeat(64),
      }));

      expect(await f.issue()).toEqual(REQUIRED);
      expect(f.api.acknowledgeGoogleChallenge).not.toHaveBeenCalled();
    },
  );

  it('rejects expired challenge delivery', async () => {
    const f = fixture();

    f.api.issueGoogleChallenge.mockImplementationOnce(() => {
      f.expire();
      return of(f.challenge);
    });

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.acknowledgeGoogleChallenge).not.toHaveBeenCalled();
  });

  it('rejects a challenge exceeding operation lifetime', async () => {
    const f = fixture();

    f.api.issueGoogleChallenge.mockReturnValueOnce(of({
      ...f.challenge,
      expiresAt: '2026-12-17T00:00:00.000Z',
    }));

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.acknowledgeGoogleChallenge).not.toHaveBeenCalled();
  });

  it('retains the operation after interrupted issuance', async () => {
    const f = fixture();

    f.api.issueGoogleChallenge.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.issueGoogleChallenge).toHaveBeenCalledTimes(1);
  });

  it('retains the operation after interrupted acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledgeGoogleChallenge.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.acknowledgeGoogleChallenge).toHaveBeenCalledTimes(1);
  });

  it('rejects expiry during acknowledgement', async () => {
    const f = fixture();

    f.api.acknowledgeGoogleChallenge.mockImplementationOnce(() => {
      f.expire();
      return of({ acknowledged: true });
    });

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
  });

  it('rejects inconsistent metadata during issuance', async () => {
    const f = fixture();

    f.api.issueGoogleChallenge.mockImplementationOnce(() => {
      const changed = f.stored();
      changed.context.revision = '3';
      f.change(JSON.stringify(changed));
      return of(f.challenge);
    });

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.api.acknowledgeGoogleChallenge).not.toHaveBeenCalled();
  });

  it('does not deliver a nonce after failed persistence', async () => {
    const f = fixture();

    f.api.acknowledgeGoogleChallenge.mockImplementationOnce(() => {
      f.adapter.setItem.mockImplementationOnce(() => {});
      return of({ acknowledged: true });
    });

    expect(await f.issue()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
  });

  it('does not deliver a nonce after notification failure', async () => {
    const f = fixture();

    f.api.acknowledgeGoogleChallenge.mockImplementationOnce(() => {
      f.notification.publish.mockReturnValueOnce(false);
      return of({ acknowledged: true });
    });

    expect(await f.issue()).toEqual(REQUIRED);
  });

  it('blocks challenge delivery after runtime closure', async () => {
    const f = fixture();

    f.api.acknowledgeGoogleChallenge.mockImplementationOnce(() => {
      f.close();
      return of({ acknowledged: true });
    });

    expect(await f.issue()).toEqual({
      kind: 'UNCONFIRMED',
    });
  });
});

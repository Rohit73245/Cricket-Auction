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

const SUCCESSOR = '18000000-0000-4000-8000-000000000005';
const NONCE = 'A'.repeat(43);
const CREDENTIAL = 'e30.e30.AA';
const TOKEN = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE';

const CHALLENGE = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '2',
  challengeSlot: 'e'.repeat(64),
  nonce: NONCE,
  expiresAt: '2026-12-15T00:05:00.000Z',
};

const ENROLLMENT = {
  operationId: SUCCESSOR,
  operationSlot: 'f'.repeat(64),
  operationExpiresAt: OP_EXPIRES,
  enrollmentSlot: '9'.repeat(64),
  enrollmentExpiresAt: '2026-12-15T00:05:00.000Z',
  token: TOKEN,
  fullName: 'Example User',
};

function fixture() {
  const kind = 'GOOGLE_LOGIN' as const;
  const rotation = false;

  const session = {
    userId: USER,
    sessionId: SESSION_ID,
    accessToken: 'fixture.access.signature',
    tokenType: 'Bearer' as const,
    expiresIn: 900,
    sessionCreatedAt: CREATED,
    sessionExpiresAt: EXPIRES,
    refreshCookieSlot: 'c'.repeat(64),
    refreshGeneration: rotation ? '8' : '0',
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

  const verified = {
    verified: true as const,
    predecessorOperationId: ID,
    successorOperationId: SUCCESSOR,
    contextRevision: '2',
    operationExpiresAt: ENROLLMENT.operationExpiresAt,
    enrollmentExpiresAt: ENROLLMENT.enrollmentExpiresAt,
    enrollmentSlot: ENROLLMENT.enrollmentSlot,
  };

  const googleApi = {
    googleLogin: vi.fn<
      CoordinatedAuthApiService['googleLogin']
    >(() => {
      expect(held).toBe(true);
      return of({
        status: 'REGISTRATION_REQUIRED',
        enrollment: ENROLLMENT,
      });
    }),

    verifyGoogleEnrollmentSuccessor: vi.fn<
      CoordinatedAuthApiService['verifyGoogleEnrollmentSuccessor']
    >(() => {
      expect(held).toBe(true);
      return of(verified);
    }),

    confirmOperation: vi.fn<
      CoordinatedAuthApiService['confirmOperation']
    >(() => {
      expect(held).toBe(true);
      expect(JSON.parse(raw).operation.id).toBe(SUCCESSOR);
      return of({
        operationId: SUCCESSOR,
        confirmed: true,
      });
    }),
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
  );

  return {
    api, execution, adapter, locks, session, notification,
    googleApi, verified,
    google: (
      challenge = CHALLENGE,
      credential = CREDENTIAL,
    ) => execution.googleLogin(
      challenge, credential, googleApi,
    ),
    change: (value: string) => { raw = value; },
    expireChallenge: () => {
      now = Date.parse(CHALLENGE.expiresAt);
    },
    stored: () => JSON.parse(raw),
    lockHeld: () => held,
    login: () => execution.login('fixture-user', 'password'),
    close: () => { available = false; },
    expire: () => { now = Date.parse(OP_EXPIRES); },
  };
}


describe('lock-held Google login execution', () => {
  it('verifies and confirms enrollment under one lock', async () => {
    const f = fixture();

    expect(await f.google()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'ENROLLMENT_AVAILABLE',
        operationId: SUCCESSOR,
        token: TOKEN,
        enrollmentSlot: ENROLLMENT.enrollmentSlot,
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.googleApi.googleLogin).toHaveBeenCalledTimes(1);
    expect(f.googleApi.verifyGoogleEnrollmentSuccessor)
      .toHaveBeenCalledTimes(1);
    expect(f.googleApi.confirmOperation)
      .toHaveBeenCalledTimes(1);

    expect(f.stored().operation).toMatchObject({
      id: SUCCESSOR,
      kind: 'GOOGLE_ENROLLMENT',
      slot: ENROLLMENT.operationSlot,
    });

    expect(f.stored().context.revision).toBe('2');
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it('finalizes an existing Google account', async () => {
    const f = fixture();

    f.googleApi.googleLogin.mockReturnValueOnce(of({
      status: 'AUTHENTICATED',
      session: f.session,
    }));

    expect(await f.google()).toMatchObject({
      kind: 'COMPLETED',
      value: {
        kind: 'SESSION_FINALIZED',
        session: f.session,
      },
    });

    expect(f.locks.request).toHaveBeenCalledTimes(1);
    expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
    expect(f.stored().operation).toBeNull();
    expect(f.stored().context.revision).toBe('3');
    expect(f.googleApi.verifyGoogleEnrollmentSuccessor)
      .not.toHaveBeenCalled();
  });

  it('never persists Google or enrollment secrets', async () => {
    const f = fixture();
    await f.google();

    const writes = JSON.stringify(f.adapter.setItem.mock.calls);

    for (const secret of [
      TOKEN,
      NONCE,
      CREDENTIAL,
      ENROLLMENT.fullName,
      ENROLLMENT.enrollmentSlot,
      CHALLENGE.challengeSlot,
    ]) {
      expect(writes).not.toContain(secret);
    }
  });

  it('preserves existing refresh metadata during handoff', async () => {
    const f = fixture();

    const original = f.stored();
    original.refresh = {
      slot: 'd'.repeat(64),
      generation: '7',
      expiresAt: EXPIRES,
    };

    f.change(JSON.stringify(original));

    expect(await f.google()).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'ENROLLMENT_AVAILABLE' },
    });

    expect(f.stored().refresh).toEqual(original.refresh);
  });

  it.each([
    { contextRevision: '1' },
    { contextSlot: 'd'.repeat(64) },
    { challengeSlot: 'a'.repeat(64) },
    { challengeSlot: 'invalid' },
    { nonce: '' },
    { expiresAt: CREATED },
  ])('blocks invalid challenge before preparation', async change => {
    const f = fixture();

    expect(await f.google({
      ...CHALLENGE, ...change,
    })).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation)
      .not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
  });

  it.each(['', 'x'.repeat(8193)])(
    'blocks invalid credential before preparation',
    async credential => {
      const f = fixture();

      expect(await f.google(CHALLENGE, credential))
        .toEqual(REQUIRED);

      expect(f.api.prepareDurableOperation)
        .not.toHaveBeenCalled();
    },
  );

  it('blocks a challenge colliding with the prepared operation', async () => {
    const f = fixture();

    expect(await f.google({
      ...CHALLENGE,
      challengeSlot: 'b'.repeat(64),
    })).toEqual(REQUIRED);

    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
  });

  it('blocks expiry during operation confirmation', async () => {
    const f = fixture();

    f.api.confirmOperation.mockImplementationOnce(() => {
      f.expireChallenge();
      return of({ operationId: ID, confirmed: true });
    });

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
  });

  it('preserves predecessor after interrupted Google login', async () => {
    const f = fixture();

    f.googleApi.googleLogin.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.googleApi.googleLogin).toHaveBeenCalledTimes(1);
  });

  it('preserves predecessor after interrupted verification', async () => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockReturnValueOnce(
        throwError(() => new Error('Interrupted')),
      );

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it.each([
    { predecessorOperationId: SUCCESSOR },
    { successorOperationId: ID },
    { contextRevision: '3' },
    { operationExpiresAt: EXPIRES },
    { enrollmentExpiresAt: CREATED },
    { enrollmentSlot: '8'.repeat(64) },
  ])('rejects substituted successor evidence', async change => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockReturnValueOnce(of({
        ...f.verified, ...change,
      }));

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it('blocks expired enrollment delivery', async () => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockImplementationOnce(() => {
        f.expireChallenge();
        return of(f.verified);
      });

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it('does not overwrite newer metadata during verification', async () => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockImplementationOnce(() => {
        const newer = f.stored();
        newer.context.revision = '3';
        f.change(JSON.stringify(newer));
        return of(f.verified);
      });

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().context.revision).toBe('3');
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it('blocks confirmation after successor persistence failure', async () => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockImplementationOnce(() => {
        f.adapter.setItem.mockImplementationOnce(() => {});
        return of(f.verified);
      });

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(ID);
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it('blocks confirmation after notification failure', async () => {
    const f = fixture();

    f.googleApi.verifyGoogleEnrollmentSuccessor
      .mockImplementationOnce(() => {
        f.notification.publish.mockReturnValueOnce(false);
        return of(f.verified);
      });

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.googleApi.confirmOperation).not.toHaveBeenCalled();
  });

  it('preserves successor after interrupted confirmation', async () => {
    const f = fixture();

    f.googleApi.confirmOperation.mockReturnValueOnce(
      throwError(() => new Error('Interrupted')),
    );

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(SUCCESSOR);

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.googleApi.googleLogin).toHaveBeenCalledTimes(1);
  });

  it('rejects substituted successor confirmation', async () => {
    const f = fixture();

    f.googleApi.confirmOperation.mockReturnValueOnce(of({
      operationId: ID,
      confirmed: true,
    }));

    expect(await f.google()).toEqual(REQUIRED);
    expect(f.stored().operation.id).toBe(SUCCESSOR);
  });

  it('blocks enrollment delivery after expiry during confirmation', async () => {
    const f = fixture();

    f.googleApi.confirmOperation.mockImplementationOnce(() => {
      f.expireChallenge();
      return of({
        operationId: SUCCESSOR,
        confirmed: true,
      });
    });

    expect(await f.google()).toEqual(REQUIRED);
  });

  it('blocks enrollment delivery after runtime closure', async () => {
    const f = fixture();

    f.googleApi.confirmOperation.mockImplementationOnce(() => {
      f.close();
      return of({
        operationId: SUCCESSOR,
        confirmed: true,
      });
    });

    expect(await f.google()).toEqual({
      kind: 'UNCONFIRMED',
    });
  });
});


describe('Operation-specific Google adoption', () => {
  it('adopts authenticated Google credentials under the lock', async () => {
    const f = fixture();

    f.googleApi.googleLogin.mockReturnValueOnce(of({
      status: 'AUTHENTICATED',
      session: f.session,
    }));

    const adoption = vi.fn(async (
      evidence: import('./browser-session-execution').FinalizedSessionEvidence,
      isCurrent: () => boolean,
    ) => {
      expect(f.lockHeld()).toBe(true);
      expect(isCurrent()).toBe(true);
      expect(evidence.session).toEqual(f.session);
      expect(f.stored().operation).toBeNull();
      expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
      return true;
    });

    expect(await f.execution.googleLogin(
      CHALLENGE, CREDENTIAL, f.googleApi, adoption,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(adoption).toHaveBeenCalledTimes(1);
    expect(adoption.mock.calls[0][1]()).toBe(false);
    expect(f.lockHeld()).toBe(false);
  });

  it('does not adopt during enrollment handoff', async () => {
    const f = fixture();
    const adoption = vi.fn(async () => true);

    await f.execution.googleLogin(
      CHALLENGE, CREDENTIAL, f.googleApi, adoption,
    );

    expect(adoption).not.toHaveBeenCalled();
    expect(f.stored().operation.kind).toBe('GOOGLE_ENROLLMENT');
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'interrupted'])(
    'does not replay Google login after %s adoption',
    async reason => {
      const f = fixture();

      f.googleApi.googleLogin.mockReturnValueOnce(of({
        status: 'AUTHENTICATED',
        session: f.session,
      }));

      const adoption = vi.fn(async () => {
        if (reason === 'interrupted') {
          throw new Error('Interrupted adoption');
        }

        return false;
      });

      expect(await f.execution.googleLogin(
        CHALLENGE, CREDENTIAL, f.googleApi, adoption,
      )).toEqual(REQUIRED);

      expect(adoption).toHaveBeenCalledTimes(1);
      expect(f.googleApi.googleLogin).toHaveBeenCalledTimes(1);
      expect(f.api.acknowledge).toHaveBeenCalledTimes(1);
      expect(f.stored().operation).toBeNull();
    },
  );
});


describe('Live lock-held Google login eligibility', () => {
  function invoke(
    f: ReturnType<typeof fixture>,
    eligibility: () => boolean,
  ) {
    return f.execution.googleLogin(
      CHALLENGE,
      CREDENTIAL,
      f.googleApi,
      undefined,
      eligibility,
    );
  }

  it('blocks Google login before durable preparation', async () => {
    const f = fixture();

    const eligibility = vi.fn(() => {
      expect(f.lockHeld()).toBe(true);
      return false;
    });

    expect(await invoke(f, eligibility)).toEqual(REQUIRED);

    expect(eligibility).toHaveBeenCalled();
    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('fails closed when Google eligibility throws', async () => {
    const f = fixture();

    expect(await invoke(f, () => {
      throw new Error('Synthetic eligibility failure');
    })).toEqual(REQUIRED);

    expect(f.api.prepareDurableOperation).not.toHaveBeenCalled();
    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks Google consumption after invalidation', async () => {
    const f = fixture();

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
    expect(f.stored().operation.id).toBe(ID);
    expect(f.googleApi.googleLogin).not.toHaveBeenCalled();
    expect(
      f.googleApi.verifyGoogleEnrollmentSuccessor,
    ).not.toHaveBeenCalled();
    expect(f.api.acknowledge).not.toHaveBeenCalled();
  });
});

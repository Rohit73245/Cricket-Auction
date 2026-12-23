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

  const enrollmentApi = {
    completeGoogleEnrollment: vi.fn<
      CoordinatedAuthApiService['completeGoogleEnrollment']
    >(() => {
      expect(held).toBe(true);
      return of(session);
    }),
    continueGoogleEnrollment: vi.fn<
      CoordinatedAuthApiService['continueGoogleEnrollment']
    >(() => {
      expect(held).toBe(true);
      return of(session);
    }),
  };

  return {
    enrollmentApi,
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


async function enrollment(f: ReturnType<typeof fixture>) {
  const result = await f.google();

  if (
    result.kind !== 'COMPLETED' ||
    result.value.kind !== 'ENROLLMENT_AVAILABLE'
  ) {
    throw new Error('Enrollment fixture failed.');
  }

  return result.value;
}

function statusSequence(
  f: ReturnType<typeof fixture>,
  outcome: 'PENDING' | 'ACCOUNT_COMMITTED',
) {
  f.api.status.mockReset()
    .mockReturnValueOnce(of({
      outcome,
      contextRevision: '2',
      originalRevision: '2',
    }))
    .mockReturnValueOnce(of({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
      originalRevision: '2',
    }))
    .mockReturnValueOnce(of({
      outcome: 'ACKNOWLEDGED',
      contextRevision: '3',
      originalRevision: '2',
    }));
}

describe('Browser Google enrollment execution', () => {

  it.each(['ab', 'invalid username', 'x'.repeat(21)])(
    'allows corrected local input before submission',
    async username => {
      const f = fixture();
      const evidence = await enrollment(f);

      statusSequence(f, 'PENDING');

      expect(await f.execution.completeGoogleEnrollment(
        evidence, username, null, f.enrollmentApi,
      )).toEqual(REQUIRED);

      expect(f.api.status).not.toHaveBeenCalled();
      expect(f.enrollmentApi.completeGoogleEnrollment)
        .not.toHaveBeenCalled();

      const result = await f.execution.completeGoogleEnrollment(
        evidence, 'fixture-user', null, f.enrollmentApi,
      );

      expect(result).toMatchObject({
        kind: 'COMPLETED',
        value: { kind: 'SESSION_FINALIZED' },
      });

      expect(f.enrollmentApi.completeGoogleEnrollment)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('preserves evidence after interrupted read-only status', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    f.api.status.mockReset().mockReturnValueOnce(
      throwError(() => new Error('Interrupted status')),
    );

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();

    statusSequence(f, 'PENDING');

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toMatchObject({
      kind: 'COMPLETED',
      value: { kind: 'SESSION_FINALIZED' },
    });

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .toHaveBeenCalledTimes(1);
  });

  it('does not restore evidence after rejected mutation', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    statusSequence(f, 'PENDING');

    f.enrollmentApi.completeGoogleEnrollment
      .mockReturnValueOnce(
        throwError(() => ({ status: 409 })),
      );

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'corrected-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects metadata changes during status verification', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    f.api.status.mockReset().mockImplementationOnce(() => {
      const newer = f.stored();
      newer.context.revision = '3';
      f.change(JSON.stringify(newer));

      return of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();

    expect(f.stored().context.revision).toBe('3');
  });

  it('rejects enrollment expiry during status verification', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    f.api.status.mockReset().mockImplementationOnce(() => {
      f.expireChallenge();

      return of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('completes enrollment under the shared lock', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    statusSequence(f, 'PENDING');

    const result = await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    );

    expect(result.kind).toBe('COMPLETED');

    if (result.kind === 'COMPLETED') {
      expect(result.value.kind).toBe('SESSION_FINALIZED');
    }

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .toHaveBeenCalledTimes(1);

    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();

    expect(f.locks.request).toHaveBeenCalledTimes(2);
    expect(f.stored().operation).toBeNull();
    expect(f.stored().context.revision).toBe('3');
    expect(JSON.stringify(f.stored())).not.toContain(TOKEN);
    expect(JSON.stringify(f.stored()))
      .not.toContain(f.session.accessToken);
  });

  it('rejects copied enrollment evidence', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    expect(await f.execution.completeGoogleEnrollment(
      { ...evidence }, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('never replays an interrupted completion', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    statusSequence(f, 'PENDING');

    f.enrollmentApi.completeGoogleEnrollment
      .mockReturnValueOnce(throwError(() => new Error('Lost response')));

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .toHaveBeenCalledTimes(1);

    expect(f.stored().operation.id).toBe(SUCCESSOR);
  });

  it('continues an already committed account without recreating it', async () => {
    const f = fixture();
    await enrollment(f);

    statusSequence(f, 'ACCOUNT_COMMITTED');

    const result = await f.execution.continueGoogleEnrollment(
      SUCCESSOR, f.enrollmentApi,
    );

    expect(result.kind).toBe('COMPLETED');

    if (result.kind === 'COMPLETED') {
      expect(result.value.kind).toBe('SESSION_FINALIZED');
    }

    expect(f.enrollmentApi.continueGoogleEnrollment)
      .toHaveBeenCalledTimes(1);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();

    expect(f.stored().operation).toBeNull();
  });

  it('rejects continuation before account commitment', async () => {
    const f = fixture();
    await enrollment(f);

    statusSequence(f, 'PENDING');

    expect(await f.execution.continueGoogleEnrollment(
      SUCCESSOR, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects completion after account commitment', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    statusSequence(f, 'ACCOUNT_COMMITTED');

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects an unrelated continuation operation', async () => {
    const f = fixture();
    await enrollment(f);

    expect(await f.execution.continueGoogleEnrollment(
      ID, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects expired enrollment credentials', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    f.expireChallenge();

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects completion after runtime closure', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    f.close();

    expect(await f.execution.completeGoogleEnrollment(
      evidence, 'fixture-user', null, f.enrollmentApi,
    )).toEqual({ kind: 'UNAVAILABLE' });

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });
});


describe('Operation-specific Google adoption', () => {
  it.each(['completion', 'continuation'] as const)(
    'adopts credentials under the shared lock during %s',
    async mode => {
      const f = fixture();
      const enrollmentEvidence = await enrollment(f);

      statusSequence(
        f,
        mode === 'completion'
          ? 'PENDING'
          : 'ACCOUNT_COMMITTED',
      );

      const adoption = vi.fn(async (
        evidence: import('./browser-session-execution').FinalizedSessionEvidence,
        isCurrent: () => boolean,
      ) => {
        expect(f.lockHeld()).toBe(true);
        expect(isCurrent()).toBe(true);
        expect(evidence.session).toEqual(f.session);
        expect(f.stored().operation).toBeNull();
        return true;
      });

      const result = mode === 'completion'
        ? await f.execution.completeGoogleEnrollment(
            enrollmentEvidence,
            'fixture-user',
            null,
            f.enrollmentApi,
            adoption,
          )
        : await f.execution.continueGoogleEnrollment(
            SUCCESSOR,
            f.enrollmentApi,
            adoption,
          );

      expect(result).toMatchObject({
        kind: 'COMPLETED',
        value: { kind: 'SESSION_FINALIZED' },
      });

      expect(adoption).toHaveBeenCalledTimes(1);
      expect(adoption.mock.calls[0][1]()).toBe(false);
      expect(f.lockHeld()).toBe(false);
      expect(f.locks.request).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['completion', 'continuation'] as const)(
    'preserves finalized metadata after failed %s adoption',
    async mode => {
      const f = fixture();
      const enrollmentEvidence = await enrollment(f);

      statusSequence(
        f,
        mode === 'completion'
          ? 'PENDING'
          : 'ACCOUNT_COMMITTED',
      );

      const adoption = vi.fn(async () => false);

      const result = mode === 'completion'
        ? await f.execution.completeGoogleEnrollment(
            enrollmentEvidence,
            'fixture-user',
            null,
            f.enrollmentApi,
            adoption,
          )
        : await f.execution.continueGoogleEnrollment(
            SUCCESSOR,
            f.enrollmentApi,
            adoption,
          );

      expect(result).toEqual(REQUIRED);
      expect(adoption).toHaveBeenCalledTimes(1);
      expect(f.stored().operation).toBeNull();
      expect(f.stored().context.revision).toBe('3');

      expect(f.enrollmentApi.completeGoogleEnrollment)
        .toHaveBeenCalledTimes(mode === 'completion' ? 1 : 0);

      expect(f.enrollmentApi.continueGoogleEnrollment)
        .toHaveBeenCalledTimes(mode === 'continuation' ? 1 : 0);
    },
  );

  it('never adopts before account commitment on continuation', async () => {
    const f = fixture();
    await enrollment(f);

    statusSequence(f, 'PENDING');

    const adoption = vi.fn(async () => true);

    expect(await f.execution.continueGoogleEnrollment(
      SUCCESSOR, f.enrollmentApi, adoption,
    )).toEqual(REQUIRED);

    expect(adoption).not.toHaveBeenCalled();
    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();
  });

  it('never adopts copied enrollment evidence', async () => {
    const f = fixture();
    const evidence = await enrollment(f);

    const adoption = vi.fn(async () => true);

    expect(await f.execution.completeGoogleEnrollment(
      { ...evidence },
      'fixture-user',
      null,
      f.enrollmentApi,
      adoption,
    )).toEqual(REQUIRED);

    expect(adoption).not.toHaveBeenCalled();
    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
  });
});


describe('Live Google enrollment eligibility', () => {
  async function obtainEvidence(
    f: ReturnType<typeof fixture>,
  ) {
    const result = await f.google();

    if (
      result.kind !== 'COMPLETED' ||
      result.value.kind !== 'ENROLLMENT_AVAILABLE'
    ) {
      throw new Error('Expected verified enrollment evidence');
    }

    return result.value;
  }

  it('blocks enrollment before any status or mutation request', async () => {
    const f = fixture();
    const evidence = await obtainEvidence(f);

    f.api.status.mockClear();
    f.adapter.setItem.mockClear();

    const eligibility = vi.fn(() => {
      expect(f.lockHeld()).toBe(true);
      return false;
    });

    expect(await f.execution.completeGoogleEnrollment(
      evidence,
      'fixture-user',
      null,
      f.enrollmentApi,
      undefined,
      eligibility,
    )).toEqual(REQUIRED);

    expect(eligibility).toHaveBeenCalled();
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(SUCCESSOR);
  });

  it('blocks enrollment invalidated during status verification', async () => {
    const f = fixture();
    const evidence = await obtainEvidence(f);

    let eligible = true;

    f.api.status.mockReset();

    f.api.status.mockImplementationOnce(() => {
      eligible = false;

      return of({
        outcome: 'PENDING',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.execution.completeGoogleEnrollment(
      evidence,
      'fixture-user',
      null,
      f.enrollmentApi,
      undefined,
      () => {
        expect(f.lockHeld()).toBe(true);
        return eligible;
      },
    )).toEqual(REQUIRED);

    expect(f.api.status).toHaveBeenCalledTimes(1);
    expect(f.enrollmentApi.completeGoogleEnrollment)
      .not.toHaveBeenCalled();
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(SUCCESSOR);

    // The original evidence must not have been consumed
    // because no account-creation request was attempted.
    f.api.status.mockClear();

    f.api.status.mockReturnValueOnce(of({
      outcome: 'PENDING',
      contextRevision: '2',
      originalRevision: '2',
    }));

    f.enrollmentApi.completeGoogleEnrollment
      .mockReturnValueOnce(
        throwError(() => new Error('Synthetic interruption')),
      );

    expect(await f.execution.completeGoogleEnrollment(
      evidence,
      'fixture-user',
      null,
      f.enrollmentApi,
      undefined,
      () => true,
    )).toEqual(REQUIRED);

    expect(f.enrollmentApi.completeGoogleEnrollment)
      .toHaveBeenCalledTimes(1);
  });

  it('blocks continuation before status verification', async () => {
    const f = fixture();
    await obtainEvidence(f);

    f.api.status.mockClear();
    f.adapter.setItem.mockClear();

    const eligibility = vi.fn(() => {
      expect(f.lockHeld()).toBe(true);
      return false;
    });

    expect(await f.execution.continueGoogleEnrollment(
      SUCCESSOR,
      f.enrollmentApi,
      undefined,
      eligibility,
    )).toEqual(REQUIRED);

    expect(eligibility).toHaveBeenCalled();
    expect(f.api.status).not.toHaveBeenCalled();
    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();
    expect(f.adapter.setItem).not.toHaveBeenCalled();
  });

  it('blocks continuation invalidated during status verification', async () => {
    const f = fixture();
    await obtainEvidence(f);

    let eligible = true;

    f.api.status.mockReset();

    f.api.status.mockImplementationOnce(() => {
      eligible = false;

      return of({
        outcome: 'ACCOUNT_COMMITTED',
        contextRevision: '2',
        originalRevision: '2',
      });
    });

    expect(await f.execution.continueGoogleEnrollment(
      SUCCESSOR,
      f.enrollmentApi,
      undefined,
      () => {
        expect(f.lockHeld()).toBe(true);
        return eligible;
      },
    )).toEqual(REQUIRED);

    expect(f.api.status).toHaveBeenCalledTimes(1);
    expect(f.enrollmentApi.continueGoogleEnrollment)
      .not.toHaveBeenCalled();
    expect(f.api.acknowledge).not.toHaveBeenCalled();
    expect(f.stored().operation.id).toBe(SUCCESSOR);
  });
});

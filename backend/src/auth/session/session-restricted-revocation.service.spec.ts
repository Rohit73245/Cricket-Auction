import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  SessionRevocationService,
} from './session-revocation.service.js';

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  lockUser: vi.fn(),
  lockSession: vi.fn(),
  identify: vi.fn(),
  revalidate: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock(
  './session-transaction.policy.js',
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import('./session-transaction.policy.js')
    >();

    return {
      ...actual,
      configureSessionTransaction: mocks.configure,
      lockSessionUser: mocks.lockUser,
      lockAuthSession: mocks.lockSession,
      identifyRefreshToken: mocks.identify,
    };
  },
);

vi.mock(
  './session-revalidation.policy.js',
  () => ({
    revalidateLockedSession: mocks.revalidate,
  }),
);

vi.mock(
  './session-revocation.policy.js',
  () => ({
    revokeLockedSession: mocks.revoke,
  }),
);

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  'abcdef12-2222-4222-8222-222222222222';

const OTHER_ID =
  '33333333-3333-4333-8333-333333333333';

const HASH = 'a'.repeat(64);
const NOW = 1_800_000_000_000;

function currentIdentity() {
  return {
    source: 'CURRENT',
    userId: USER_ID,
    sessionId: SESSION_ID,
  };
}

function currentValidation() {
  return {
    kind: 'CURRENT',
    session: {
      userId: USER_ID,
      sessionId: SESSION_ID,
      expiresAtMs: NOW + 60_000,
      lastUsedAtMs: NOW - 10_000,
    },
  };
}

describe('Restricted session revocation service', () => {
  const tx = {};
  const transaction = vi.fn();
  const events: string[] = [];

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new SessionRevocationService(prisma);

  const run = () =>
    service.revokeSessionWithCurrentRefreshHash(
      USER_ID,
      SESSION_ID,
      HASH,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    events.length = 0;

    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    transaction.mockImplementation(async (callback) => {
      events.push('begin');
      const result = await callback(tx);
      events.push('commit');
      return result;
    });

    mocks.configure.mockImplementation(async () => {
      events.push('configure');
    });

    mocks.lockUser.mockImplementation(async () => {
      events.push('user-lock');
      return true;
    });

    mocks.lockSession.mockImplementation(async () => {
      events.push('session-lock');
      return true;
    });

    mocks.identify.mockImplementation(async () => {
      events.push('identify');
      return currentIdentity();
    });

    mocks.revalidate.mockImplementation(async () => {
      events.push('revalidate');
      return currentValidation();
    });

    mocks.revoke.mockImplementation(async () => {
      events.push('revoke');
      return { kind: 'REVOKED' };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns an immutable successful outcome', async () => {
    const result = await run();

    expect(result).toEqual({ kind: 'REVOKED' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('enforces the exact authorization and lock order', async () => {
    await run();

    expect(events).toEqual([
      'begin',
      'configure',
      'user-lock',
      'session-lock',
      'identify',
      'revalidate',
      'revoke',
      'commit',
    ]);
  });

  it('uses the established transaction options', async () => {
    await run();

    expect(transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );
  });

  it('uses the same transaction for all operations', async () => {
    await run();

    expect(mocks.configure)
      .toHaveBeenCalledExactlyOnceWith(tx);

    expect(mocks.lockUser)
      .toHaveBeenCalledExactlyOnceWith(tx, USER_ID);

    expect(mocks.lockSession)
      .toHaveBeenCalledExactlyOnceWith(
        tx, USER_ID, SESSION_ID,
      );

    expect(mocks.identify)
      .toHaveBeenCalledExactlyOnceWith(tx, HASH);

    expect(mocks.revalidate)
      .toHaveBeenCalledExactlyOnceWith(
        tx, USER_ID, SESSION_ID, HASH, NOW,
      );

    expect(mocks.revoke)
      .toHaveBeenCalledExactlyOnceWith(
        tx, USER_ID, SESSION_ID, true,
      );
  });

  it('normalizes uppercase UUID identifiers', async () => {
    await service.revokeSessionWithCurrentRefreshHash(
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
      HASH,
    );

    expect(mocks.revoke)
      .toHaveBeenCalledExactlyOnceWith(
        tx, USER_ID, SESSION_ID, true,
      );
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(64),
    'A'.repeat(64),
    123,
    {},
  ])('rejects malformed hash %j before transaction', async (hash) => {
    await expect(
      service.revokeSessionWithCurrentRefreshHash(
        USER_ID, SESSION_ID, hash,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([null, undefined, '', 'invalid', 123, {}])(
    'rejects malformed user identity %j',
    async (userId) => {
      await expect(
        service.revokeSessionWithCurrentRefreshHash(
          userId, SESSION_ID, HASH,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it.each([null, undefined, '', 'invalid', 123, {}])(
    'rejects malformed session identity %j',
    async (sessionId) => {
      await expect(
        service.revokeSessionWithCurrentRefreshHash(
          USER_ID, sessionId, HASH,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects a missing user without locking a session', async () => {
    mocks.lockUser.mockResolvedValueOnce(false);

    await expect(run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.identify).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('rejects a missing session without identifying credentials', async () => {
    mocks.lockSession.mockResolvedValueOnce(false);

    await expect(run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.identify).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    { ...currentIdentity(), source: 'HISTORY' },
    { ...currentIdentity(), source: 'UNKNOWN' },
    { ...currentIdentity(), userId: OTHER_ID },
    { ...currentIdentity(), sessionId: OTHER_ID },
  ])('rejects unrelated or noncurrent identity %j', async (identity) => {
    mocks.identify.mockResolvedValueOnce(identity);

    await expect(run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each(['INVALID', 'DUPLICATE', 'REPLAY'])(
    'rejects locked classification %s without mutation',
    async (kind) => {
      mocks.revalidate.mockResolvedValueOnce({ kind });

      await expect(run())
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(mocks.revoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    { kind: 'UNKNOWN' },
    { kind: 'CURRENT' },
    {
      kind: 'CURRENT',
      session: {
        ...currentValidation().session,
        userId: OTHER_ID,
      },
    },
    {
      kind: 'CURRENT',
      session: {
        ...currentValidation().session,
        sessionId: OTHER_ID,
      },
    },
  ])('fails closed on inconsistent revalidation %j', async (result) => {
    mocks.revalidate.mockResolvedValueOnce(result);

    await expect(run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([-1000, -1, 0])(
    'rejects session expiration offset %s',
    async (offset) => {
      mocks.revalidate.mockResolvedValueOnce({
        kind: 'CURRENT',
        session: {
          ...currentValidation().session,
          expiresAtMs: NOW + offset,
        },
      });

      await expect(run())
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(mocks.revoke).not.toHaveBeenCalled();
    },
  );

  it('rejects expiry at the final locked decision', async () => {
    mocks.revoke.mockResolvedValueOnce(null);

    await expect(run())
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    undefined,
    {},
    { kind: 'ALREADY_REVOKED' },
    { kind: 'UNKNOWN' },
  ])('fails closed on unexpected revocation result %j', async (result) => {
    mocks.revoke.mockResolvedValueOnce(result);

    await expect(run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it.each([
    'configure',
    'lockUser',
    'lockSession',
    'identify',
    'revalidate',
    'revoke',
  ] as const)('maps %s failure to unavailable', async (stage) => {
    mocks[stage].mockRejectedValueOnce(
      new Error('Synthetic internal failure'),
    );

    await expect(run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(events).not.toContain('commit');
  });

  it('does not report success when transaction commit fails', async () => {
    transaction.mockImplementationOnce(async (callback) => {
      await callback(tx);
      throw new Error('Synthetic commit failure');
    });

    await expect(run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(mocks.revoke).toHaveBeenCalledOnce();
  });

  it('waits for transaction commit before reporting success', async () => {
    let releaseCommit!: () => void;
    let signalReady!: () => void;

    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });

    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });

    transaction.mockImplementationOnce(async (callback) => {
      const result = await callback(tx);
      signalReady();
      await commitGate;
      return result;
    });

    let completed = false;

    const pending = run().then((result) => {
      completed = true;
      return result;
    });

    await ready;

    expect(mocks.revoke).toHaveBeenCalledOnce();
    expect(completed).toBe(false);

    releaseCommit();

    await expect(pending).resolves.toEqual({
      kind: 'REVOKED',
    });

    expect(completed).toBe(true);
  });

  it('preserves ordinary logout without restricted checks', async () => {
    await expect(
      service.revokeSession(USER_ID, SESSION_ID),
    ).resolves.toEqual({ kind: 'REVOKED' });

    expect(mocks.identify).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();

    expect(mocks.revoke)
      .toHaveBeenCalledExactlyOnceWith(
        tx, USER_ID, SESSION_ID,
      );
  });

  describe('Restricted logout asynchronous transaction safety', () => {
    function deferred() {
      let resolve!: () => void;

      const promise = new Promise<void>((done) => {
        resolve = done;
      });

      return { promise, resolve };
    }

    it('waits for the user lock before locking the session', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockUser.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return true;
      });

      const pending = run();

      await entered.promise;

      try {
        expect(mocks.lockSession).not.toHaveBeenCalled();
        expect(mocks.identify).not.toHaveBeenCalled();
        expect(mocks.revalidate).not.toHaveBeenCalled();
        expect(mocks.revoke).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await pending;
      }

      await expect(pending).resolves.toEqual({
        kind: 'REVOKED',
      });
    });

    it('waits for the session lock before reading credentials', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockSession.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return true;
      });

      const pending = run();

      await entered.promise;

      try {
        expect(mocks.identify).not.toHaveBeenCalled();
        expect(mocks.revalidate).not.toHaveBeenCalled();
        expect(mocks.revoke).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await pending;
      }

      await expect(pending).resolves.toEqual({
        kind: 'REVOKED',
      });
    });

    it('rejects a credential rotated while waiting for the session lock', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockSession.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return true;
      });

      const pending = run();

      const rejection = expect(pending)
        .rejects.toBeInstanceOf(UnauthorizedException);

      await entered.promise;

      try {
        expect(mocks.identify).not.toHaveBeenCalled();

        mocks.identify.mockResolvedValueOnce({
          ...currentIdentity(),
          source: 'HISTORY',
        });
      } finally {
        release.resolve();
        await rejection;
      }

      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('rejects a session removed while waiting for its lock', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockSession.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return false;
      });

      const pending = run();

      const rejection = expect(pending)
        .rejects.toBeInstanceOf(UnauthorizedException);

      await entered.promise;

      release.resolve();

      await rejection;

      expect(mocks.identify).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('rejects a session revoked before locked revalidation', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockSession.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return true;
      });

      const pending = run();

      const rejection = expect(pending)
        .rejects.toBeInstanceOf(UnauthorizedException);

      await entered.promise;

      mocks.revalidate.mockResolvedValueOnce({
        kind: 'INVALID',
      });

      release.resolve();

      await rejection;

      expect(mocks.identify).toHaveBeenCalledOnce();
      expect(mocks.revalidate).toHaveBeenCalledOnce();
      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('uses fresh time after waiting for the session lock', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.lockSession.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return true;
      });

      const pending = run();

      const rejection = expect(pending)
        .rejects.toBeInstanceOf(UnauthorizedException);

      await entered.promise;

      vi.mocked(Date.now).mockReturnValue(NOW + 60_000);

      release.resolve();

      await rejection;

      expect(mocks.revalidate)
        .toHaveBeenCalledExactlyOnceWith(
          tx,
          USER_ID,
          SESSION_ID,
          HASH,
          NOW + 60_000,
        );

      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('rejects expiry during asynchronous revalidation', async () => {
      mocks.revalidate.mockImplementationOnce(async () => {
        await Promise.resolve();

        vi.mocked(Date.now).mockReturnValue(
          NOW + 60_000,
        );

        return currentValidation();
      });

      await expect(run())
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('waits for credential identification before revalidation', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.identify.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return currentIdentity();
      });

      const pending = run();

      await entered.promise;

      try {
        expect(mocks.revalidate).not.toHaveBeenCalled();
        expect(mocks.revoke).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await pending;
      }

      await expect(pending).resolves.toEqual({
        kind: 'REVOKED',
      });
    });

    it('waits for locked revalidation before revoking', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.revalidate.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return currentValidation();
      });

      const pending = run();

      await entered.promise;

      try {
        expect(mocks.revoke).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await pending;
      }

      await expect(pending).resolves.toEqual({
        kind: 'REVOKED',
      });
    });

    it('does not retry a transaction after a lock failure', async () => {
      mocks.lockSession.mockRejectedValueOnce(
        new Error('Synthetic lock timeout'),
      );

      await expect(run())
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(transaction).toHaveBeenCalledOnce();
      expect(mocks.lockSession).toHaveBeenCalledOnce();
      expect(mocks.identify).not.toHaveBeenCalled();
      expect(mocks.revoke).not.toHaveBeenCalled();
    });

    it('does not retry after an ambiguous commit failure', async () => {
      transaction.mockImplementationOnce(async (callback) => {
        await callback(tx);
        throw new Error('Synthetic commit acknowledgement failure');
      });

      await expect(run())
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(transaction).toHaveBeenCalledOnce();
      expect(mocks.revoke).toHaveBeenCalledOnce();
    });

    it('does not report success before asynchronous revocation completes', async () => {
      const entered = deferred();
      const release = deferred();

      mocks.revoke.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return { kind: 'REVOKED' };
      });

      let completed = false;

      const pending = run().then((result) => {
        completed = true;
        return result;
      });

      await entered.promise;

      try {
        expect(completed).toBe(false);
        expect(events).not.toContain('commit');
      } finally {
        release.resolve();
        await pending;
      }

      expect(completed).toBe(true);
      expect(events).toContain('commit');
    });
  });
});

import {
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
    };
  },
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

const INVALID_MESSAGE =
  'Invalid authentication credentials.';

const UNAVAILABLE_MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('SessionRevocationService', () => {
  const tx = {};
  const transaction = vi.fn();
  const events: string[] = [];

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new SessionRevocationService(prisma);

  const run = () => service.revokeSession(
    USER_ID,
    SESSION_ID,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    events.length = 0;

    transaction.mockImplementation(
      async (callback) => {
        events.push('begin');
        const result = await callback(tx);
        events.push('commit');
        return result;
      },
    );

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

    mocks.revoke.mockImplementation(async () => {
      events.push('revoke');
      return { kind: 'REVOKED' };
    });
  });

  it('returns an immutable successful outcome', async () => {
    const result = await run();

    expect(result).toEqual({ kind: 'REVOKED' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses the established transaction configuration', async () => {
    await run();

    expect(transaction).toHaveBeenCalledOnce();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );
  });

  it('enforces the exact lock and mutation order', async () => {
    await run();

    expect(events).toEqual([
      'begin',
      'configure',
      'user-lock',
      'session-lock',
      'revoke',
      'commit',
    ]);
  });

  it('uses the same transaction for every operation', async () => {
    await run();

    expect(mocks.configure).toHaveBeenCalledExactlyOnceWith(tx);

    expect(mocks.lockUser).toHaveBeenCalledExactlyOnceWith(
      tx,
      USER_ID,
    );

    expect(mocks.lockSession).toHaveBeenCalledExactlyOnceWith(
      tx,
      USER_ID,
      SESSION_ID,
    );

    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(
      tx,
      USER_ID,
      SESSION_ID,
    );
  });

  it('normalizes valid uppercase identifiers', async () => {
    await service.revokeSession(
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
    );

    expect(mocks.lockUser).toHaveBeenCalledWith(
      tx,
      USER_ID,
    );

    expect(mocks.revoke).toHaveBeenCalledWith(
      tx,
      USER_ID,
      SESSION_ID,
    );
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    ' ',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed user identity %#', async (id) => {
    await expect(
      service.revokeSession(id, SESSION_ID),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(transaction).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    ' ',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed session identity %#', async (id) => {
    await expect(
      service.revokeSession(USER_ID, id),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(transaction).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('rejects an unknown account without locking a session', async () => {
    mocks.lockUser.mockResolvedValue(false);

    await expect(run()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('rejects an unknown or unowned session', async () => {
    mocks.lockSession.mockResolvedValue(false);

    await expect(run()).rejects.toThrow(INVALID_MESSAGE);

    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('returns idempotent success for an already revoked session', async () => {
    mocks.revoke.mockResolvedValue({
      kind: 'ALREADY_REVOKED',
    });

    const result = await run();

    expect(result).toEqual({
      kind: 'ALREADY_REVOKED',
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(events.at(-1)).toBe('commit');
  });

  it.each([
    undefined,
    null,
    0,
    1,
    'true',
    {},
  ])('rejects malformed user lock outcome %#', async (value) => {
    mocks.lockUser.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(events).not.toContain('commit');
  });

  it.each([
    undefined,
    null,
    0,
    1,
    'true',
    {},
  ])('rejects malformed session lock outcome %#', async (value) => {
    mocks.lockSession.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(events).not.toContain('commit');
  });

  it.each([
    'configure',
    'lockUser',
    'lockSession',
    'revoke',
  ] as const)(
    'sanitizes %s failure and prevents commit',
    async (stage) => {
      mocks[stage].mockRejectedValue(
        new Error('Synthetic confidential failure'),
      );

      const error = await run().catch(
        (failure: unknown) => failure,
      );

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      const exception =
        error as ServiceUnavailableException;

      expect(exception.getStatus()).toBe(503);
      expect(exception.message).toBe(UNAVAILABLE_MESSAGE);

      expect(
        JSON.stringify(exception.getResponse()),
      ).not.toContain('Synthetic confidential failure');

      expect(events).not.toContain('commit');

      if (stage !== 'revoke') {
        expect(mocks.revoke).not.toHaveBeenCalled();
      }
    },
  );

  it('sanitizes transaction acquisition failure', async () => {
    transaction.mockRejectedValue(
      new Error('Synthetic acquisition failure'),
    );

    await expect(run()).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([
    'REVOKED',
    'ALREADY_REVOKED',
  ] as const)(
    'does not report %s before commit',
    async (kind) => {
      const callbackFinished = deferred();
      const allowCommit = deferred();

      mocks.revoke.mockResolvedValue({ kind });

      transaction.mockImplementationOnce(
        async (callback) => {
          const result = await callback(tx);

          callbackFinished.resolve();

          await allowCommit.promise;

          return result;
        },
      );

      let settled = false;

      const pending = run().then((result) => {
        settled = true;
        return result;
      });

      try {
        await callbackFinished.promise;

        expect(settled).toBe(false);
      } finally {
        allowCommit.resolve();
      }

      expect(await pending).toEqual({ kind });
      expect(settled).toBe(true);
    },
  );

  it.each([
    'REVOKED',
    'ALREADY_REVOKED',
  ] as const)(
    'does not return %s when commit fails',
    async (kind) => {
      mocks.revoke.mockResolvedValue({ kind });

      transaction.mockImplementationOnce(
        async (callback) => {
          await callback(tx);

          throw new Error('Synthetic commit failure');
        },
      );

      await expect(run()).rejects.toThrow(
        UNAVAILABLE_MESSAGE,
      );

      expect(mocks.revoke).toHaveBeenCalledOnce();
    },
  );

  it.each([
    undefined,
    null,
    {},
    { kind: 'INVALID' },
    { kind: 'UNKNOWN' },
    { kind: 123 },
  ])('rejects malformed policy outcome %# before commit', async (value) => {
    mocks.revoke.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(events).not.toContain('commit');
  });

  it.each([
    undefined,
    {},
    { kind: 'UNKNOWN' },
  ])('rejects malformed transaction outcome %#', async (value) => {
    transaction.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(UNAVAILABLE_MESSAGE);
  });

  it('never exposes unexpected credential fields', async () => {
    mocks.revoke.mockResolvedValue({
      kind: 'REVOKED',
      refreshTokenHash: 'synthetic-secret',
      refreshToken: 'synthetic-token',
      userId: USER_ID,
      sessionId: SESSION_ID,
    });

    const result = await run();

    expect(Object.keys(result)).toEqual(['kind']);

    expect(JSON.stringify(result)).not.toContain(
      'synthetic',
    );
  });

  it('does not report missing-session failure before transaction completion', async () => {
    const callbackFinished = deferred();
    const allowCommit = deferred();

    mocks.lockSession.mockResolvedValue(false);

    transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback(tx);

        callbackFinished.resolve();

        await allowCommit.promise;

        return result;
      },
    );

    let settled = false;

    const pending = run().then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );

    try {
      await callbackFinished.promise;

      expect(settled).toBe(false);
    } finally {
      allowCommit.resolve();
    }

    expect(await pending).toBeInstanceOf(
      UnauthorizedException,
    );

    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});

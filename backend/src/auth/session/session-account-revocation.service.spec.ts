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
  revokeSingle: vi.fn(),
  revokeAll: vi.fn(),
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
    revokeLockedSession: mocks.revokeSingle,
  }),
);

vi.mock(
  './session-account-revocation.policy.js',
  () => ({
    revokeAccountSessionsLocked: mocks.revokeAll,
  }),
);

const USER_ID =
  'abcdef12-1111-4111-8111-111111111111';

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

describe('Account-wide SessionRevocationService', () => {
  const tx = {};
  const transaction = vi.fn();
  const events: string[] = [];

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new SessionRevocationService(prisma);

  const run = () => service.revokeAllSessions(USER_ID);

  beforeEach(() => {
    vi.resetAllMocks();
    events.length = 0;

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

    mocks.revokeAll.mockImplementation(async () => {
      events.push('revoke-all');

      return {
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 3,
      };
    });
  });

  it('returns immutable successful metadata', async () => {
    const result = await run();

    expect(result).toEqual({
      kind: 'ACCOUNT_SESSIONS_REVOKED',
      revokedCount: 3,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses exactly one configured transaction', async () => {
    await run();

    expect(transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );
  });

  it('enforces the User-first mutation order', async () => {
    await run();

    expect(events).toEqual([
      'begin',
      'configure',
      'user-lock',
      'revoke-all',
      'commit',
    ]);
  });

  it('uses the same transaction throughout', async () => {
    await run();

    expect(mocks.configure)
      .toHaveBeenCalledExactlyOnceWith(tx);

    expect(mocks.lockUser)
      .toHaveBeenCalledExactlyOnceWith(tx, USER_ID);

    expect(mocks.revokeAll)
      .toHaveBeenCalledExactlyOnceWith(tx, USER_ID);
  });

  it('does not invoke the single-session policy', async () => {
    await run();

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revokeSingle).not.toHaveBeenCalled();
  });

  it('normalizes uppercase account identifiers', async () => {
    await service.revokeAllSessions(
      USER_ID.toUpperCase(),
    );

    expect(mocks.lockUser)
      .toHaveBeenCalledWith(tx, USER_ID);

    expect(mocks.revokeAll)
      .toHaveBeenCalledWith(tx, USER_ID);
  });

  it.each([0, 1, 2, 10, 100, 1000])(
    'returns the committed revocation count %s',
    async (count) => {
      mocks.revokeAll.mockResolvedValue({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: count,
      });

      expect(await run()).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: count,
      });

      expect(events.at(-1)).toBe('commit');
    },
  );

  it('supports idempotent repeated revocation', async () => {
    mocks.revokeAll
      .mockResolvedValueOnce({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 3,
      })
      .mockResolvedValueOnce({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 0,
      });

    expect((await run()).revokedCount).toBe(3);
    expect((await run()).revokedCount).toBe(0);

    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    undefined,
    null,
    '',
    ' ',
    'invalid',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
    `${USER_ID} `,
    ` ${USER_ID}`,
  ])('rejects malformed account identity %#', async (id) => {
    await expect(
      service.revokeAllSessions(id),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(transaction).not.toHaveBeenCalled();
    expect(mocks.revokeAll).not.toHaveBeenCalled();
  });

  it('rejects an unknown account with generic 401', async () => {
    mocks.lockUser.mockResolvedValue(false);

    const error = await run().catch(
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(UnauthorizedException);

    const exception = error as UnauthorizedException;

    expect(exception.getStatus()).toBe(401);
    expect(exception.message).toBe(INVALID_MESSAGE);

    expect(mocks.revokeAll).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    0,
    1,
    'true',
    {},
  ])('rejects malformed User lock outcome %#', async (value) => {
    mocks.lockUser.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.revokeAll).not.toHaveBeenCalled();
    expect(events).not.toContain('commit');
  });

  it.each([
    'configure',
    'lockUser',
    'revokeAll',
  ] as const)(
    'sanitizes %s failures',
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

      if (stage !== 'revokeAll') {
        expect(mocks.revokeAll).not.toHaveBeenCalled();
      }
    },
  );

  it('sanitizes transaction acquisition failures', async () => {
    transaction.mockRejectedValue(
      new Error('Synthetic acquisition failure'),
    );

    await expect(run()).rejects.toThrow(
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.revokeAll).not.toHaveBeenCalled();
  });

  it.each([0, 3])(
    'does not report count %s before commit',
    async (count) => {
      const callbackFinished = deferred();
      const allowCommit = deferred();

      mocks.revokeAll.mockResolvedValue({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: count,
      });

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

      expect((await pending).revokedCount).toBe(count);
      expect(settled).toBe(true);
    },
  );

  it.each([0, 3])(
    'does not return count %s after commit failure',
    async (count) => {
      mocks.revokeAll.mockResolvedValue({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: count,
      });

      transaction.mockImplementationOnce(
        async (callback) => {
          await callback(tx);

          throw new Error('Synthetic commit failure');
        },
      );

      await expect(run()).rejects.toThrow(
        UNAVAILABLE_MESSAGE,
      );

      expect(mocks.revokeAll).toHaveBeenCalledOnce();
    },
  );

  const malformedOutcomes = [
    undefined,
    null,
    {},
    { kind: 'REVOKED', revokedCount: 3 },
    { kind: 'ACCOUNT_SESSIONS_REVOKED' },
    ...[
      null,
      -1,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      '3',
      true,
      {},
      Number.MAX_SAFE_INTEGER + 1,
    ].map(revokedCount => ({
      kind: 'ACCOUNT_SESSIONS_REVOKED',
      revokedCount,
    })),
  ];

  it.each(malformedOutcomes)(
    'rejects malformed policy outcome %# before commit',
    async (value) => {
      mocks.revokeAll.mockResolvedValue(value);

      await expect(run()).rejects.toThrow(
        UNAVAILABLE_MESSAGE,
      );

      expect(events).not.toContain('commit');
    },
  );

  it.each(
    malformedOutcomes.filter(value => value !== null),
  )(
    'rejects malformed transaction outcome %#',
    async (value) => {
      transaction.mockResolvedValue(value);

      await expect(run()).rejects.toThrow(
        UNAVAILABLE_MESSAGE,
      );
    },
  );

  it('never exposes unexpected credential fields', async () => {
    mocks.revokeAll.mockResolvedValue({
      kind: 'ACCOUNT_SESSIONS_REVOKED',
      revokedCount: 3,
      refreshTokenHash: 'synthetic-secret',
      passwordHash: 'synthetic-password',
      userId: USER_ID,
    });

    const result = await run();

    expect(Object.keys(result).sort()).toEqual([
      'kind',
      'revokedCount',
    ]);

    expect(JSON.stringify(result)).not.toContain(
      'synthetic',
    );

    expect(JSON.stringify(result)).not.toContain(
      USER_ID,
    );
  });
});

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  SessionRevocationService,
} from './session-revocation.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

const USER_A =
  'abcdef12-1111-4111-8111-111111111111';

const USER_B =
  'abcdef12-2222-4222-8222-222222222222';

const SESSION_A =
  '11111111-1111-4111-8111-111111111111';

const SESSION_B =
  '22222222-2222-4222-8222-222222222222';

const SESSION_C =
  '33333333-3333-4333-8333-333333333333';

const NOW = 1_800_000_000_000;

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>(done => {
    resolve = done;
  });

  return { promise, resolve };
}

function makeSession(
  id: string,
  userId: string,
  hash: string,
) {
  return {
    id,
    userId,
    refreshTokenHash: hash.repeat(64),
    createdAt: new Date(NOW - 60000),
    expiresAt: new Date(NOW + 3600000),
    lastUsedAt: new Date(NOW - 30000),
    updatedAt: new Date(NOW - 30000),
    revokedAt: null as Date | null,
  };
}

type SessionRow = ReturnType<typeof makeSession>;

function fixture() {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);

  const rows = new Map<string, SessionRow>([
    [SESSION_A, makeSession(SESSION_A, USER_A, 'a')],
    [SESSION_B, makeSession(SESSION_B, USER_A, 'b')],
    [SESSION_C, makeSession(SESSION_C, USER_B, 'c')],
  ]);

  const locks = new Map<string, Promise<void>>();

  const firstMutation = deferred();
  const releaseFirstCommit = deferred();
  const contention = deferred();

  const events: string[] = [];

  let transactionCount = 0;
  let mutationCount = 0;
  let failFirstCommit = false;

  const transaction = vi.fn(async (
    callback: (tx: unknown) => Promise<unknown>,
    options: unknown,
  ) => {
    expect(options).toEqual(
      SESSION_TRANSACTION_OPTIONS,
    );

    const number = ++transactionCount;

    let lockedUser: string | undefined;
    let releaseLock: (() => void) | undefined;

    const pendingRows = new Map<string, SessionRow>();

    const read = (id: string) =>
      pendingRows.get(id) ?? rows.get(id);

    function stage(row: SessionRow) {
      pendingRows.set(row.id, row);
      mutationCount++;
    }

    const tx = {
      $executeRaw: vi.fn(async () => {
        events.push(`${number}:configure`);
        return 0;
      }),

      $queryRaw: vi.fn(async (
        sql: TemplateStringsArray,
        ...parameters: unknown[]
      ) => {
        const statement = Array.from(sql).join('?');

        if (
          statement.includes('"User"') &&
          statement.includes('FOR UPDATE')
        ) {
          const userId = String(parameters[0]);

          if (![USER_A, USER_B].includes(userId)) {
            return [];
          }

          const previous = locks.get(userId);
          const current = deferred();

          locks.set(userId, current.promise);

          releaseLock = () => {
            current.resolve();

            if (locks.get(userId) === current.promise) {
              locks.delete(userId);
            }
          };

          if (previous) {
            events.push(`${number}:waiting`);
            contention.resolve();
            await previous;
          }

          lockedUser = userId;

          events.push(`${number}:user-lock`);

          return [{ id: userId }];
        }

        if (
          statement.includes('"AuthSession"') &&
          statement.includes('FOR UPDATE')
        ) {
          expect(lockedUser).toBeDefined();

          const sessionId = parameters.find(
            value => rows.has(String(value)),
          );

          const row = read(String(sessionId));

          if (
            !row ||
            row.userId !== lockedUser ||
            !parameters.includes(lockedUser)
          ) {
            return [];
          }

          events.push(`${number}:session-lock`);

          return [{ id: row.id }];
        }

        throw new Error('Unexpected synthetic SQL');
      }),

      authSession: {
        findUnique: vi.fn(async (input: {
          where: {
            id: string;
            userId: string;
          };
        }) => {
          const row = read(input.where.id);

          if (!row || row.userId !== input.where.userId) {
            return null;
          }

          expect(row.userId).toBe(lockedUser);

          return structuredClone(row);
        }),

        update: vi.fn(async (input: {
          where: {
            id: string;
            userId: string;
            refreshTokenHash: string;
            revokedAt: null;
          };
          data: {
            revokedAt: Date;
            updatedAt: Date;
          };
        }) => {
          const row = read(input.where.id);

          if (
            !row ||
            row.userId !== input.where.userId ||
            row.refreshTokenHash !==
              input.where.refreshTokenHash ||
            row.revokedAt !== null
          ) {
            throw new Error('Synthetic conditional update failed');
          }

          expect(row.userId).toBe(lockedUser);

          const updated = {
            ...row,
            ...input.data,
          };

          stage(updated);

          return structuredClone(updated);
        }),

        updateMany: vi.fn(async (input: {
          where: {
            userId: string;
            revokedAt: null;
          };
          data: {
            revokedAt: Date;
            updatedAt: Date;
          };
        }) => {
          expect(input.where.userId).toBe(lockedUser);

          expect(input.where).toEqual({
            userId: lockedUser,
            revokedAt: null,
          });

          let count = 0;

          for (const id of rows.keys()) {
            const row = read(id)!;

            if (
              row.userId === input.where.userId &&
              row.revokedAt === null
            ) {
              stage({
                ...row,
                ...input.data,
              });

              count++;
            }
          }

          return { count };
        }),
      },
    };

    try {
      const result = await callback(tx);

      if (number === 1) {
        firstMutation.resolve();

        await releaseFirstCommit.promise;

        if (failFirstCommit) {
          throw new Error(
            'Synthetic confidential commit failure',
          );
        }
      }

      for (const [id, row] of pendingRows) {
        rows.set(id, row);
      }

      events.push(`${number}:commit`);

      return result;
    } finally {
      releaseLock?.();
    }
  });

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new SessionRevocationService(prisma);

  return {
    service,
    rows,
    events,
    transaction,
    firstMutation,
    releaseFirstCommit,
    contention,

    mutations: () => mutationCount,

    rejectFirstCommit: () => {
      failFirstCommit = true;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Deterministic session revocation concurrency', () => {
  it('serializes repeated single-session revocations', async () => {
    const f = fixture();

    const first = f.service.revokeSession(
      USER_A,
      SESSION_A,
    );

    let second: typeof first | undefined;

    try {
      await f.firstMutation.promise;

      second = f.service.revokeSession(
        USER_A,
        SESSION_A,
      );

      await f.contention.promise;

      expect(f.rows.get(SESSION_A)?.revokedAt).toBeNull();

      f.releaseFirstCommit.resolve();

      expect(await first).toEqual({
        kind: 'REVOKED',
      });

      expect(await second).toEqual({
        kind: 'ALREADY_REVOKED',
      });

      expect(f.mutations()).toBe(1);

      expect(f.events.indexOf('1:commit'))
        .toBeLessThan(f.events.indexOf('2:user-lock'));

      expect(f.rows.get(SESSION_A)?.revokedAt)
        .toEqual(new Date(NOW));

      expect(f.rows.get(SESSION_B)?.revokedAt).toBeNull();
      expect(f.rows.get(SESSION_C)?.revokedAt).toBeNull();
    } finally {
      f.releaseFirstCommit.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it('serializes repeated account-wide revocations', async () => {
    const f = fixture();

    const first = f.service.revokeAllSessions(USER_A);

    let second: typeof first | undefined;

    try {
      await f.firstMutation.promise;

      second = f.service.revokeAllSessions(USER_A);

      await f.contention.promise;

      expect(f.rows.get(SESSION_A)?.revokedAt).toBeNull();
      expect(f.rows.get(SESSION_B)?.revokedAt).toBeNull();

      f.releaseFirstCommit.resolve();

      expect(await first).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 2,
      });

      expect(await second).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 0,
      });

      expect(f.mutations()).toBe(2);

      expect(f.rows.get(SESSION_C)?.revokedAt).toBeNull();

      expect(f.events.indexOf('1:commit'))
        .toBeLessThan(f.events.indexOf('2:user-lock'));
    } finally {
      f.releaseFirstCommit.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it('preserves single-session revocation during later logout-all', async () => {
    const f = fixture();

    const first = f.service.revokeSession(
      USER_A,
      SESSION_A,
    );

    let second:
      | ReturnType<typeof f.service.revokeAllSessions>
      | undefined;

    try {
      await f.firstMutation.promise;

      second = f.service.revokeAllSessions(USER_A);

      await f.contention.promise;

      vi.mocked(Date.now).mockReturnValue(NOW + 1000);

      f.releaseFirstCommit.resolve();

      expect(await first).toEqual({
        kind: 'REVOKED',
      });

      expect(await second).toEqual({
        kind: 'ACCOUNT_SESSIONS_REVOKED',
        revokedCount: 1,
      });

      expect(f.rows.get(SESSION_A)?.revokedAt)
        .toEqual(new Date(NOW));

      expect(f.rows.get(SESSION_B)?.revokedAt)
        .toEqual(new Date(NOW + 1000));

      expect(f.rows.get(SESSION_C)?.revokedAt).toBeNull();

      expect(f.mutations()).toBe(2);
    } finally {
      f.releaseFirstCommit.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it('makes single-session logout idempotent after logout-all', async () => {
    const f = fixture();

    const first = f.service.revokeAllSessions(USER_A);

    let second:
      | ReturnType<typeof f.service.revokeSession>
      | undefined;

    try {
      await f.firstMutation.promise;

      second = f.service.revokeSession(
        USER_A,
        SESSION_A,
      );

      await f.contention.promise;

      vi.mocked(Date.now).mockReturnValue(NOW + 1000);

      f.releaseFirstCommit.resolve();

      expect((await first).revokedCount).toBe(2);

      expect(await second).toEqual({
        kind: 'ALREADY_REVOKED',
      });

      expect(f.rows.get(SESSION_A)?.revokedAt)
        .toEqual(new Date(NOW));

      expect(f.rows.get(SESSION_B)?.revokedAt)
        .toEqual(new Date(NOW));

      expect(f.rows.get(SESSION_C)?.revokedAt).toBeNull();

      expect(f.mutations()).toBe(2);
    } finally {
      f.releaseFirstCommit.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it('allows an unrelated account to commit independently', async () => {
    const f = fixture();

    const first = f.service.revokeAllSessions(USER_A);

    try {
      await f.firstMutation.promise;

      expect(await f.service.revokeAllSessions(USER_B))
        .toEqual({
          kind: 'ACCOUNT_SESSIONS_REVOKED',
          revokedCount: 1,
        });

      expect(f.rows.get(SESSION_A)?.revokedAt).toBeNull();
      expect(f.rows.get(SESSION_B)?.revokedAt).toBeNull();

      expect(f.rows.get(SESSION_C)?.revokedAt)
        .toEqual(new Date(NOW));

      expect(f.events).not.toContain('1:commit');
      expect(f.events).toContain('2:commit');

      f.releaseFirstCommit.resolve();

      expect((await first).revokedCount).toBe(2);
    } finally {
      f.releaseFirstCommit.resolve();
      await Promise.allSettled([first]);
    }
  });

  it.each(['SINGLE', 'ALL'] as const)(
    'does not return %s success before commit',
    async mode => {
      const f = fixture();

      let completed = false;

      const pending = (
        mode === 'SINGLE'
          ? f.service.revokeSession(USER_A, SESSION_A)
          : f.service.revokeAllSessions(USER_A)
      ).then(result => {
        completed = true;
        return result;
      });

      try {
        await f.firstMutation.promise;

        expect(completed).toBe(false);

        expect(f.rows.get(SESSION_A)?.revokedAt).toBeNull();

        f.releaseFirstCommit.resolve();

        await pending;

        expect(completed).toBe(true);
        expect(f.events).toContain('1:commit');
      } finally {
        f.releaseFirstCommit.resolve();
        await Promise.allSettled([pending]);
      }
    },
  );

  it.each(['SINGLE', 'ALL'] as const)(
    'sanitizes %s commit failure without publishing changes',
    async mode => {
      const f = fixture();

      const before = structuredClone(f.rows);

      f.rejectFirstCommit();

      const pending = (
        mode === 'SINGLE'
          ? f.service.revokeSession(USER_A, SESSION_A)
          : f.service.revokeAllSessions(USER_A)
      ).then(
        value => ({ status: 'fulfilled', value } as const),
        reason => ({ status: 'rejected', reason } as const),
      );

      try {
        await f.firstMutation.promise;

        f.releaseFirstCommit.resolve();

        const result = await pending;

        expect(result.status).toBe('rejected');

        if (result.status !== 'rejected') {
          throw new Error('Unexpected revocation success');
        }

        expect(result.reason).toMatchObject({
          status: 503,
          message:
            'Authentication temporarily unavailable. Please try again.',
        });

        expect(JSON.stringify(result.reason))
          .not.toContain('Synthetic confidential');

        expect(f.rows).toEqual(before);

        expect(f.events).not.toContain('1:commit');

        expect(await f.service.revokeAllSessions(USER_A))
          .toEqual({
            kind: 'ACCOUNT_SESSIONS_REVOKED',
            revokedCount: 2,
          });
      } finally {
        f.releaseFirstCommit.resolve();
        await pending;
      }
    },
  );
});

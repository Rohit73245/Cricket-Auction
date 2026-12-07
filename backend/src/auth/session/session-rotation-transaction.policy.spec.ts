import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  identifyRefreshToken,
  lockAuthSession,
} from './session-transaction.policy.js';

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const SESSION_ID =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const HASH = 'a'.repeat(64);

function transaction() {
  const queryRaw = vi.fn().mockResolvedValue([]);

  const tx = {
    $queryRaw: queryRaw,
  } as unknown as Prisma.TransactionClient;

  return { tx, queryRaw };
}

function sqlText(value: unknown): string {
  return Array.from(
    value as TemplateStringsArray,
  ).join('?').replace(/\s+/g, ' ').trim();
}

const invalidHashes = [
  '',
  'a'.repeat(63),
  'a'.repeat(65),
  'A'.repeat(64),
  'g'.repeat(64),
  'a'.repeat(63) + '\n',
  'a'.repeat(63) + ' ',
  null,
  undefined,
  123,
  {},
  [],
];

const invalidIds = [
  '',
  'invalid',
  'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa',
  'aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa',
  USER_ID + ' ',
  USER_ID + '\n',
  null,
  undefined,
  123,
  {},
  [],
];

describe('Consistent refresh token identification', () => {
  it('returns null for an unknown hash', async () => {
    const { tx, queryRaw } = transaction();

    await expect(
      identifyRefreshToken(tx, HASH),
    ).resolves.toBeNull();

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it.each(['CURRENT', 'HISTORICAL'] as const)(
    'identifies a %s hash',
    async (source) => {
      const { tx, queryRaw } = transaction();

      queryRaw.mockResolvedValueOnce([{
        sessionId: SESSION_ID,
        userId: USER_ID,
        source,
      }]);

      const result = await identifyRefreshToken(tx, HASH);

      expect(result).toEqual({
        sessionId: SESSION_ID,
        userId: USER_ID,
        source,
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('uses one parameterized statement across both tables', async () => {
    const { tx, queryRaw } = transaction();

    await identifyRefreshToken(tx, HASH);

    expect(queryRaw).toHaveBeenCalledTimes(1);

    const [sql, ...parameters] = queryRaw.mock.calls[0];
    const statement = sqlText(sql);

    expect(statement).toBe(
      'SELECT s."id" AS "sessionId", ' +
      's."userId" AS "userId", ' +
      '\'CURRENT\'::text AS "source" ' +
      'FROM "AuthSession" AS s ' +
      'WHERE s."refreshTokenHash" = ? ' +
      'UNION ALL ' +
      'SELECT s."id" AS "sessionId", ' +
      's."userId" AS "userId", ' +
      '\'HISTORICAL\'::text AS "source" ' +
      'FROM "AuthRefreshTokenHistory" AS h ' +
      'INNER JOIN "AuthSession" AS s ' +
      'ON s."id" = h."sessionId" ' +
      'WHERE h."tokenHash" = ?',
    );

    expect(parameters).toEqual([HASH, HASH]);
    expect(statement).not.toContain(HASH);
    expect(statement).not.toContain('FOR UPDATE');
  });

  it('rejects an ambiguous cross-table match', async () => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce([
      {
        sessionId: SESSION_ID,
        userId: USER_ID,
        source: 'CURRENT',
      },
      {
        sessionId: SESSION_ID,
        userId: USER_ID,
        source: 'HISTORICAL',
      },
    ]);

    await expect(
      identifyRefreshToken(tx, HASH),
    ).rejects.toThrow(
      'Invalid refresh token identification.',
    );
  });

  it.each([
    null,
    {},
    {
      sessionId: 'invalid',
      userId: USER_ID,
      source: 'CURRENT',
    },
    {
      sessionId: SESSION_ID,
      userId: 'invalid',
      source: 'CURRENT',
    },
    {
      sessionId: SESSION_ID,
      userId: USER_ID,
      source: 'UNKNOWN',
    },
  ])('rejects malformed identification %#', async (row) => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce([row]);

    await expect(
      identifyRefreshToken(tx, HASH),
    ).rejects.toThrow(
      'Invalid refresh token identification.',
    );
  });

  it('normalizes identifiers and excludes extra fields', async () => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce([{
      sessionId: SESSION_ID.toUpperCase(),
      userId: USER_ID.toUpperCase(),
      source: 'CURRENT',
      unexpected: 'synthetic-extra-field',
    }]);

    await expect(
      identifyRefreshToken(tx, HASH),
    ).resolves.toEqual({
      sessionId: SESSION_ID,
      userId: USER_ID,
      source: 'CURRENT',
    });
  });

  it.each(invalidHashes)(
    'rejects invalid hash %# without querying',
    async (hash) => {
      const { tx, queryRaw } = transaction();

      await expect(
        identifyRefreshToken(tx, hash),
      ).rejects.toBeInstanceOf(TypeError);

      expect(queryRaw).not.toHaveBeenCalled();
    },
  );

  it('propagates database lookup failure', async () => {
    const { tx, queryRaw } = transaction();

    const failure = new Error('Synthetic lookup failure');

    queryRaw.mockRejectedValueOnce(failure);

    await expect(
      identifyRefreshToken(tx, HASH),
    ).rejects.toBe(failure);
  });
});

describe('Owned session row locking', () => {
  it('locks the exact session belonging to the user', async () => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce([{ id: SESSION_ID }]);

    await expect(
      lockAuthSession(tx, USER_ID, SESSION_ID),
    ).resolves.toBe(true);

    expect(queryRaw).toHaveBeenCalledTimes(1);

    const [sql, ...parameters] = queryRaw.mock.calls[0];

    expect(sqlText(sql)).toBe(
      'SELECT "id" FROM "AuthSession" ' +
      'WHERE "id" = ?::uuid ' +
      'AND "userId" = ?::uuid FOR UPDATE',
    );

    expect(parameters).toEqual([SESSION_ID, USER_ID]);

    expect(sqlText(sql)).not.toContain(SESSION_ID);
    expect(sqlText(sql)).not.toContain(USER_ID);
  });

  it('returns false when no owned session exists', async () => {
    const { tx } = transaction();

    await expect(
      lockAuthSession(tx, USER_ID, SESSION_ID),
    ).resolves.toBe(false);
  });

  it('normalizes uppercase identifiers before querying', async () => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce([{ id: SESSION_ID }]);

    await expect(
      lockAuthSession(
        tx,
        USER_ID.toUpperCase(),
        SESSION_ID.toUpperCase(),
      ),
    ).resolves.toBe(true);

    expect(
      queryRaw.mock.calls[0].slice(1),
    ).toEqual([SESSION_ID, USER_ID]);
  });

  it.each([
    { rows: [{ id: USER_ID }] },
    { rows: [{ id: SESSION_ID }, { id: SESSION_ID }] },
    { rows: [{}] },
    { rows: [null] },
  ])('rejects an invalid lock result %#', async ({ rows }) => {
    const { tx, queryRaw } = transaction();

    queryRaw.mockResolvedValueOnce(rows);

    await expect(
      lockAuthSession(tx, USER_ID, SESSION_ID),
    ).rejects.toThrow('Invalid session lock result.');
  });

  it.each(invalidIds)(
    'rejects invalid user identifier %#',
    async (value) => {
      const { tx, queryRaw } = transaction();

      await expect(
        lockAuthSession(tx, value, SESSION_ID),
      ).rejects.toBeInstanceOf(TypeError);

      expect(queryRaw).not.toHaveBeenCalled();
    },
  );

  it.each(invalidIds)(
    'rejects invalid session identifier %#',
    async (value) => {
      const { tx, queryRaw } = transaction();

      await expect(
        lockAuthSession(tx, USER_ID, value),
      ).rejects.toBeInstanceOf(TypeError);

      expect(queryRaw).not.toHaveBeenCalled();
    },
  );

  it('propagates session lock failure', async () => {
    const { tx, queryRaw } = transaction();

    const failure = new Error('Synthetic lock timeout');

    queryRaw.mockRejectedValueOnce(failure);

    await expect(
      lockAuthSession(tx, USER_ID, SESSION_ID),
    ).rejects.toBe(failure);
  });
});

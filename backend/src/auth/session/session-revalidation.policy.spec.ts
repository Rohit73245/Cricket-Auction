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
  revalidateLockedSession,
} from './session-revalidation.policy.js';

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const SESSION_ID =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const OTHER_ID =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const CURRENT_HASH = 'a'.repeat(64);
const HISTORICAL_HASH = 'b'.repeat(64);

const NOW = 1_800_000_000_000;

function fixture() {
  const row = {
    id: SESSION_ID,
    userId: USER_ID,
    refreshTokenHash: CURRENT_HASH,
    createdAt: new Date(NOW - 60_000),
    expiresAt: new Date(NOW + 60_000),
    lastUsedAt: new Date(NOW - 1000),
    revokedAt: null,
  };

  const findSession = vi.fn()
    .mockResolvedValue(row);

  const queryRaw = vi.fn()
    .mockResolvedValue([{
      sessionId: SESSION_ID,
      userId: USER_ID,
      source: 'CURRENT',
    }]);

  const findHistory = vi.fn()
    .mockResolvedValue({
      sessionId: SESSION_ID,
      tokenHash: HISTORICAL_HASH,
      consumedAt: new Date(NOW - 1000),
    });

  const tx = {
    authSession: {
      findUnique: findSession,
    },
    authRefreshTokenHistory: {
      findUnique: findHistory,
    },
    $queryRaw: queryRaw,
  } as unknown as Prisma.TransactionClient;

  function run(
    hash: unknown = CURRENT_HASH,
    now: unknown = NOW,
  ) {
    return revalidateLockedSession(
      tx,
      USER_ID,
      SESSION_ID,
      hash,
      now,
    );
  }

  function historical(elapsedMs: number) {
    const consumedAt = new Date(NOW - elapsedMs);

    findSession.mockResolvedValue({
      ...row,
      lastUsedAt: new Date(NOW),
    });

    queryRaw.mockResolvedValue([{
      sessionId: SESSION_ID,
      userId: USER_ID,
      source: 'HISTORICAL',
    }]);

    findHistory.mockResolvedValue({
      sessionId: SESSION_ID,
      tokenHash: HISTORICAL_HASH,
      consumedAt,
    });
  }

  return {
    row,
    tx,
    run,
    historical,
    findSession,
    queryRaw,
    findHistory,
  };
}

describe('Locked session revalidation', () => {
  it('accepts the current token using fresh state', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      kind: 'CURRENT',
      session: {
        sessionId: SESSION_ID,
        userId: USER_ID,
        createdAtMs: NOW - 60_000,
        expiresAtMs: NOW + 60_000,
        lastUsedAtMs: NOW - 1000,
      },
    });

    expect(Object.isFrozen(result)).toBe(true);

    if (result.kind === 'INVALID') {
      throw new Error('Unexpected invalid result');
    }

    expect(
      Object.isFrozen(result.session),
    ).toBe(true);

    expect(f.findHistory).not.toHaveBeenCalled();
  });

  it('selects only required session fields', async () => {
    const f = fixture();

    await f.run();

    expect(f.findSession).toHaveBeenCalledWith({
      where: { id: SESSION_ID },
      select: {
        id: true,
        userId: true,
        refreshTokenHash: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
      },
    });
  });

  it('does not expose token hashes in its result', async () => {
    const f = fixture();

    const result = await f.run();

    expect(JSON.stringify(result))
      .not.toContain(CURRENT_HASH);
  });

  it('normalizes uppercase identifiers', async () => {
    const f = fixture();

    const result = await revalidateLockedSession(
      f.tx,
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
      CURRENT_HASH,
      NOW,
    );

    expect(result.kind).toBe('CURRENT');
  });

  it('rejects a missing session', async () => {
    const f = fixture();

    f.findSession.mockResolvedValue(null);

    await expect(f.run()).resolves.toEqual({
      kind: 'INVALID',
    });

    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('rejects a revoked session', async () => {
    const f = fixture();

    f.findSession.mockResolvedValue({
      ...f.row,
      revokedAt: new Date(NOW - 500),
    });

    await expect(f.run()).resolves.toEqual({
      kind: 'INVALID',
    });

    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it.each([0, 1, 1000])(
    'rejects an expired session at offset %i',
    async (elapsedMs) => {
      const f = fixture();

      f.findSession.mockResolvedValue({
        ...f.row,
        expiresAt: new Date(NOW - elapsedMs),
        lastUsedAt: new Date(NOW - 2000),
      });

      await expect(f.run()).resolves.toEqual({
        kind: 'INVALID',
      });

      expect(f.queryRaw).not.toHaveBeenCalled();
    },
  );

  it('accepts a session one millisecond before expiry', async () => {
    const f = fixture();

    f.findSession.mockResolvedValue({
      ...f.row,
      expiresAt: new Date(NOW + 1),
    });

    expect((await f.run()).kind).toBe('CURRENT');
  });

  it('rejects an unknown presented hash', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValue([]);

    await expect(
      f.run(HISTORICAL_HASH),
    ).resolves.toEqual({
      kind: 'INVALID',
    });
  });

  it.each([0, 1, 4999, 5000])(
    'classifies consumed hash at %i ms as duplicate',
    async (elapsedMs) => {
      const f = fixture();

      f.historical(elapsedMs);

      const result = await f.run(HISTORICAL_HASH);

      expect(result.kind).toBe('DUPLICATE');
      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it.each([5001, 6000, 30_000])(
    'classifies consumed hash at %i ms as replay',
    async (elapsedMs) => {
      const f = fixture();

      f.historical(elapsedMs);

      const result = await f.run(HISTORICAL_HASH);

      expect(result.kind).toBe('REPLAY');
    },
  );

  it('revalidates a token moved from current to history', async () => {
    const f = fixture();

    f.historical(1000);

    expect(
      (await f.run(HISTORICAL_HASH)).kind,
    ).toBe('DUPLICATE');

    expect(f.findHistory).toHaveBeenCalledWith({
      where: {
        tokenHash: HISTORICAL_HASH,
      },
      select: {
        sessionId: true,
        tokenHash: true,
        consumedAt: true,
      },
    });
  });

  it.each([
    { patch: { id: OTHER_ID } },
    { patch: { userId: OTHER_ID } },
    { patch: { refreshTokenHash: 'invalid' } },
    { patch: { createdAt: new Date(NaN) } },
    { patch: { expiresAt: new Date(NaN) } },
    { patch: { lastUsedAt: new Date(NaN) } },
    { patch: { createdAt: null } },
    { patch: { expiresAt: null } },
    { patch: { lastUsedAt: null } },
    { patch: { createdAt: new Date(NOW + 1) } },
    { patch: { expiresAt: new Date(NOW - 60_000) } },
    { patch: { lastUsedAt: new Date(NOW - 60_001) } },
    { patch: { lastUsedAt: new Date(NOW + 1) } },
    { patch: { lastUsedAt: new Date(NOW + 60_000) } },
    { patch: { revokedAt: new Date(NaN) } },
    { patch: { revokedAt: new Date(NOW + 1) } },
    { patch: { revokedAt: new Date(NOW - 1001) } },
  ])('rejects malformed stored session %#', async ({ patch }) => {
    const f = fixture();

    f.findSession.mockResolvedValue({
      ...f.row,
      ...patch,
    });

    await expect(f.run()).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects a current hash missing from identification', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValue([]);

    await expect(f.run()).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects inconsistent current hash identification', async () => {
    const f = fixture();

    await expect(
      f.run(HISTORICAL_HASH),
    ).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects identification belonging to another session', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValue([{
      sessionId: OTHER_ID,
      userId: USER_ID,
      source: 'CURRENT',
    }]);

    await expect(f.run()).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects identification belonging to another user', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValue([{
      sessionId: SESSION_ID,
      userId: OTHER_ID,
      source: 'CURRENT',
    }]);

    await expect(f.run()).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects a cross-table collision', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValue([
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

    await expect(f.run()).rejects.toThrow(
      'Invalid refresh token identification.',
    );
  });

  it('rejects historical identification of the current hash', async () => {
    const f = fixture();

    f.historical(1000);

    await expect(f.run()).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it('rejects a missing historical record', async () => {
    const f = fixture();

    f.historical(1000);
    f.findHistory.mockResolvedValue(null);

    await expect(
      f.run(HISTORICAL_HASH),
    ).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it.each([
    { patch: { sessionId: OTHER_ID } },
    { patch: { tokenHash: CURRENT_HASH } },
    { patch: { consumedAt: new Date(NaN) } },
    { patch: { consumedAt: null } },
    { patch: { consumedAt: new Date(NOW + 1) } },
    { patch: { consumedAt: new Date(NOW - 60_001) } },
  ])('rejects malformed history %#', async ({ patch }) => {
    const f = fixture();

    f.historical(1000);

    f.findHistory.mockResolvedValue({
      sessionId: SESSION_ID,
      tokenHash: HISTORICAL_HASH,
      consumedAt: new Date(NOW - 1000),
      ...patch,
    });

    await expect(
      f.run(HISTORICAL_HASH),
    ).rejects.toThrow(
      'Invalid stored session state.',
    );
  });

  it.each([
    null,
    '',
    'invalid',
    'A'.repeat(64),
    'a'.repeat(63),
    123,
    {},
  ])('rejects invalid hash %# before querying', async (hash) => {
    const f = fixture();

    await expect(f.run(hash)).rejects.toBeInstanceOf(
      TypeError,
    );

    expect(f.findSession).not.toHaveBeenCalled();
  });

  it.each([
    null,
    '',
    'invalid',
    NaN,
    Infinity,
    -1,
    0,
    NOW + 0.5,
    Number.MAX_SAFE_INTEGER,
    new Date(NOW),
  ])('rejects invalid time %# before querying', async (now) => {
    const f = fixture();

    await expect(
      f.run(CURRENT_HASH, now),
    ).rejects.toBeInstanceOf(TypeError);

    expect(f.findSession).not.toHaveBeenCalled();
  });

  it('rejects invalid user identity before querying', async () => {
    const f = fixture();

    await expect(
      revalidateLockedSession(
        f.tx,
        'invalid',
        SESSION_ID,
        CURRENT_HASH,
        NOW,
      ),
    ).rejects.toBeInstanceOf(TypeError);

    expect(f.findSession).not.toHaveBeenCalled();
  });

  it('rejects invalid session identity before querying', async () => {
    const f = fixture();

    await expect(
      revalidateLockedSession(
        f.tx,
        USER_ID,
        'invalid',
        CURRENT_HASH,
        NOW,
      ),
    ).rejects.toBeInstanceOf(TypeError);

    expect(f.findSession).not.toHaveBeenCalled();
  });

  it('propagates session lookup failure', async () => {
    const f = fixture();

    const failure = new Error('Synthetic lookup failure');

    f.findSession.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);
  });

  it('propagates identification failure', async () => {
    const f = fixture();

    const failure = new Error('Synthetic query failure');

    f.queryRaw.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);
  });

  it('propagates historical lookup failure', async () => {
    const f = fixture();

    f.historical(1000);

    const failure = new Error('Synthetic history failure');

    f.findHistory.mockRejectedValue(failure);

    await expect(
      f.run(HISTORICAL_HASH),
    ).rejects.toBe(failure);
  });
});

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  revokeLockedSession,
} from './session-revocation.policy.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  'abcdef12-2222-4222-8222-222222222222';

const OTHER_ID =
  '33333333-3333-4333-8333-333333333333';

const HASH = 'a'.repeat(64);
const NOW = 1_800_000_000_000;

function storedRow() {
  return {
    id: SESSION_ID,
    userId: USER_ID,
    refreshTokenHash: HASH,
    createdAt: new Date(NOW - 120_000),
    expiresAt: new Date(NOW + 60_000),
    lastUsedAt: new Date(NOW - 10_000),
    updatedAt: new Date(NOW - 10_000),
    revokedAt: null as Date | null,
  };
}

function revokedRow() {
  return {
    ...storedRow(),
    revokedAt: new Date(NOW),
    updatedAt: new Date(NOW),
  };
}

function fixture() {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);

  const findUnique = vi.fn()
    .mockResolvedValue(storedRow());

  const update = vi.fn()
    .mockResolvedValue(revokedRow());

  const updateMany = vi.fn();
  const remove = vi.fn();
  const historyCreate = vi.fn();
  const historyDelete = vi.fn();
  const userUpdate = vi.fn();

  const tx = {
    authSession: {
      findUnique,
      update,
      updateMany,
      delete: remove,
    },
    authRefreshTokenHistory: {
      create: historyCreate,
      deleteMany: historyDelete,
    },
    user: {
      update: userUpdate,
    },
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    findUnique,
    update,
    updateMany,
    remove,
    historyCreate,
    historyDelete,
    userUpdate,
    run: () => revokeLockedSession(
      tx,
      USER_ID,
      SESSION_ID,
    ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Locked single-session revocation policy', () => {
  it('returns an immutable internal outcome', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({ kind: 'REVOKED' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('reads only the exact owned session', async () => {
    const f = fixture();

    await f.run();

    expect(f.findUnique).toHaveBeenCalledOnce();

    expect(f.findUnique).toHaveBeenCalledWith({
      where: {
        id: SESSION_ID,
        userId: USER_ID,
      },
      select: {
        id: true,
        userId: true,
        refreshTokenHash: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        updatedAt: true,
        revokedAt: true,
      },
    });
  });

  it('normalizes valid uppercase identifiers', async () => {
    const f = fixture();

    await revokeLockedSession(
      f.tx,
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
    );

    expect(f.findUnique.mock.calls[0][0].where)
      .toEqual({
        id: SESSION_ID,
        userId: USER_ID,
      });
  });

  it('uses an exact conditional update', async () => {
    const f = fixture();

    await f.run();

    expect(f.update).toHaveBeenCalledOnce();

    expect(f.update.mock.calls[0][0].where)
      .toEqual({
        id: SESSION_ID,
        userId: USER_ID,
        refreshTokenHash: HASH,
        revokedAt: null,
      });
  });

  it('changes only revocation and update timestamps', async () => {
    const f = fixture();

    await f.run();

    expect(f.update.mock.calls[0][0].data)
      .toEqual({
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
  });

  it('does not mutate other sessions, users or history', async () => {
    const f = fixture();

    await f.run();

    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.historyCreate).not.toHaveBeenCalled();
    expect(f.historyDelete).not.toHaveBeenCalled();
    expect(f.userUpdate).not.toHaveBeenCalled();
  });

  it.each([-1000, -1, 0])(
    'revokes a session with expiration offset %s',
    async (offset) => {
      const f = fixture();

      const row = {
        ...storedRow(),
        expiresAt: new Date(NOW + offset),
      };

      f.findUnique.mockResolvedValue(row);

      f.update.mockResolvedValue({
        ...row,
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });

      expect(await f.run()).toEqual({
        kind: 'REVOKED',
      });
    },
  );

  it('preserves an existing revocation timestamp', async () => {
    const f = fixture();

    const row = {
      ...storedRow(),
      revokedAt: new Date(NOW - 1000),
      updatedAt: new Date(NOW - 1000),
    };

    const before = JSON.stringify(row);

    f.findUnique.mockResolvedValue(row);

    const result = await f.run();

    expect(result).toEqual({
      kind: 'ALREADY_REVOKED',
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(f.update).not.toHaveBeenCalled();
    expect(JSON.stringify(row)).toBe(before);
  });

  it('preserves an expired previously revoked session', async () => {
    const f = fixture();

    f.findUnique.mockResolvedValue({
      ...storedRow(),
      expiresAt: new Date(NOW - 500),
      revokedAt: new Date(NOW - 1000),
      updatedAt: new Date(NOW - 1000),
    });

    expect(await f.run()).toEqual({
      kind: 'ALREADY_REVOKED',
    });

    expect(f.update).not.toHaveBeenCalled();
  });

  it('is idempotent across repeated calls', async () => {
    const f = fixture();

    f.findUnique
      .mockResolvedValueOnce(storedRow())
      .mockResolvedValueOnce(revokedRow());

    expect(await f.run()).toEqual({
      kind: 'REVOKED',
    });

    vi.mocked(Date.now).mockReturnValue(NOW + 1000);

    expect(await f.run()).toEqual({
      kind: 'ALREADY_REVOKED',
    });

    expect(f.update).toHaveBeenCalledOnce();
  });

  it('uses fresh time after the locked read', async () => {
    const f = fixture();
    const later = NOW + 1000;

    f.findUnique.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(later);
      return storedRow();
    });

    f.update.mockResolvedValue({
      ...storedRow(),
      revokedAt: new Date(later),
      updatedAt: new Date(later),
    });

    await f.run();

    expect(f.update.mock.calls[0][0].data)
      .toEqual({
        revokedAt: new Date(later),
        updatedAt: new Date(later),
      });
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed user identity %#', async (id) => {
    const f = fixture();

    await expect(
      revokeLockedSession(f.tx, id, SESSION_ID),
    ).rejects.toThrow('Session revocation failed.');

    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed session identity %#', async (id) => {
    const f = fixture();

    await expect(
      revokeLockedSession(f.tx, USER_ID, id),
    ).rejects.toThrow('Session revocation failed.');

    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('fails closed when a locked session is missing', async () => {
    const f = fixture();

    f.findUnique.mockResolvedValue(null);

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    { id: OTHER_ID },
    { userId: OTHER_ID },
    { refreshTokenHash: 'invalid' },
    { refreshTokenHash: 'A'.repeat(64) },
    { createdAt: new Date(0) },
    { createdAt: new Date(NaN) },
    { createdAt: 'invalid' },
    { expiresAt: new Date(NOW - 120_000) },
    { expiresAt: new Date(NaN) },
    { lastUsedAt: new Date(NOW - 120_001) },
    { lastUsedAt: new Date(NOW + 60_000) },
    { lastUsedAt: new Date(NOW + 1) },
    { updatedAt: new Date(NOW - 10_001) },
    { updatedAt: new Date(NOW + 1) },
    { updatedAt: new Date(NaN) },
    { revokedAt: new Date(NOW - 10_001) },
    { revokedAt: new Date(NOW + 1) },
    { revokedAt: new Date(NOW - 1) },
    { revokedAt: new Date(NaN) },
    { revokedAt: undefined },
  ])('rejects inconsistent persisted state %#', async (patch) => {
    const f = fixture();

    f.findUnique.mockResolvedValue({
      ...storedRow(),
      ...patch,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    0,
    -1,
    1.5,
    NOW - 10_001,
    Number.MAX_SAFE_INTEGER,
  ])('rejects invalid trusted time %#', async (now) => {
    const f = fixture();

    vi.mocked(Date.now).mockReturnValue(now);

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it('propagates database read failures', async () => {
    const f = fixture();
    const failure = new Error('Synthetic read failure');

    f.findUnique.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);

    expect(f.update).not.toHaveBeenCalled();
  });

  it('propagates database update failures', async () => {
    const f = fixture();
    const failure = new Error('Synthetic update failure');

    f.update.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);
  });

  it('rejects a missing update response', async () => {
    const f = fixture();

    f.update.mockResolvedValue(null);

    await expect(f.run()).rejects.toThrow();
  });

  it.each([
    { id: OTHER_ID },
    { userId: OTHER_ID },
    { refreshTokenHash: 'b'.repeat(64) },
    { refreshTokenHash: 'invalid' },
    { createdAt: new Date(NOW - 120_001) },
    { expiresAt: new Date(NOW + 60_001) },
    { lastUsedAt: new Date(NOW - 9999) },
    { updatedAt: new Date(NOW - 1) },
    { updatedAt: new Date(NaN) },
    { revokedAt: null },
    { revokedAt: new Date(NOW - 1) },
    { revokedAt: new Date(NOW + 1) },
    { revokedAt: new Date(NaN) },
  ])('rejects inconsistent mutation response %#', async (patch) => {
    const f = fixture();

    f.update.mockResolvedValue({
      ...revokedRow(),
      ...patch,
    });

    await expect(f.run()).rejects.toThrow();
  });

  it('does not expose credential hashes in its outcome', async () => {
    const f = fixture();

    const result = await f.run();

    expect(Object.keys(result)).toEqual(['kind']);
    expect(JSON.stringify(result)).not.toContain(HASH);
  });

  it('does not modify the original database row object', async () => {
    const f = fixture();
    const row = storedRow();
    const before = JSON.stringify(row);

    f.findUnique.mockResolvedValue(row);

    await f.run();

    expect(JSON.stringify(row)).toBe(before);
  });
});


describe('Restricted active-session revocation policy', () => {
  it.each([1, 1000, 60_000])(
    'revokes an active session with %s milliseconds remaining',
    async (remaining) => {
      const f = fixture();

      const row = {
        ...storedRow(),
        expiresAt: new Date(NOW + remaining),
      };

      f.findUnique.mockResolvedValue(row);

      f.update.mockResolvedValue({
        ...row,
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });

      const result = await revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      );

      expect(result).toEqual({ kind: 'REVOKED' });
      expect(Object.isFrozen(result)).toBe(true);
      expect(f.update).toHaveBeenCalledOnce();

      expect(f.update.mock.calls[0][0].where).toEqual({
        id: SESSION_ID,
        userId: USER_ID,
        refreshTokenHash: HASH,
        revokedAt: null,
      });

      expect(f.update.mock.calls[0][0].data).toEqual({
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
    },
  );

  it.each([-1000, -1, 0])(
    'rejects expiration offset %s without mutation',
    async (offset) => {
      const f = fixture();

      f.findUnique.mockResolvedValue({
        ...storedRow(),
        expiresAt: new Date(NOW + offset),
      });

      const result = await revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      );

      expect(result).toBeNull();
      expect(f.update).not.toHaveBeenCalled();
      expect(f.updateMany).not.toHaveBeenCalled();
      expect(f.remove).not.toHaveBeenCalled();
      expect(f.historyCreate).not.toHaveBeenCalled();
      expect(f.historyDelete).not.toHaveBeenCalled();
      expect(f.userUpdate).not.toHaveBeenCalled();
    },
  );

  it.each([-1000, -1, 0])(
    'rejects an existing revocation timestamp at offset %s',
    async (offset) => {
      const f = fixture();

      f.findUnique.mockResolvedValue({
        ...storedRow(),
        revokedAt: new Date(NOW + offset),
        updatedAt: new Date(NOW + offset),
      });

      const result = await revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      );

      expect(result).toBeNull();
      expect(f.update).not.toHaveBeenCalled();
    },
  );

  it.each([0, 1, 1000])(
    'rejects expiry during the database read with offset %s',
    async (offset) => {
      const f = fixture();

      const row = {
        ...storedRow(),
        expiresAt: new Date(NOW + 1000),
      };

      f.findUnique.mockImplementationOnce(async () => {
        await Promise.resolve();

        vi.mocked(Date.now).mockReturnValue(
          NOW + 1000 + offset,
        );

        return row;
      });

      const result = await revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      );

      expect(result).toBeNull();
      expect(f.update).not.toHaveBeenCalled();
    },
  );

  it('accepts one millisecond remaining after the read', async () => {
    const f = fixture();

    const row = {
      ...storedRow(),
      expiresAt: new Date(NOW + 1000),
    };

    f.findUnique.mockImplementationOnce(async () => {
      await Promise.resolve();
      vi.mocked(Date.now).mockReturnValue(NOW + 999);
      return row;
    });

    f.update.mockResolvedValue({
      ...row,
      revokedAt: new Date(NOW + 999),
      updatedAt: new Date(NOW + 999),
    });

    await expect(
      revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      ),
    ).resolves.toEqual({ kind: 'REVOKED' });

    expect(f.update).toHaveBeenCalledOnce();
  });

  it('does not mutate other sessions or credential history', async () => {
    const f = fixture();

    await revokeLockedSession(
      f.tx,
      USER_ID,
      SESSION_ID,
      true,
    );

    expect(f.update).toHaveBeenCalledOnce();
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.historyCreate).not.toHaveBeenCalled();
    expect(f.historyDelete).not.toHaveBeenCalled();
    expect(f.userUpdate).not.toHaveBeenCalled();
  });

  it('propagates database read failures', async () => {
    const f = fixture();

    f.findUnique.mockRejectedValueOnce(
      new Error('Synthetic database read failure'),
    );

    await expect(
      revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      ),
    ).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it('propagates database update failures', async () => {
    const f = fixture();

    f.update.mockRejectedValueOnce(
      new Error('Synthetic database update failure'),
    );

    await expect(
      revokeLockedSession(
        f.tx,
        USER_ID,
        SESSION_ID,
        true,
      ),
    ).rejects.toThrow();

    expect(f.update).toHaveBeenCalledOnce();
  });

  it('preserves ordinary revocation of expired sessions', async () => {
    const f = fixture();

    const row = {
      ...storedRow(),
      expiresAt: new Date(NOW),
    };

    f.findUnique.mockResolvedValue(row);

    f.update.mockResolvedValue({
      ...row,
      revokedAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });

    await expect(f.run()).resolves.toEqual({
      kind: 'REVOKED',
    });

    expect(f.update).toHaveBeenCalledOnce();
  });

  it('preserves ordinary idempotent revocation', async () => {
    const f = fixture();

    f.findUnique.mockResolvedValue(revokedRow());

    await expect(f.run()).resolves.toEqual({
      kind: 'ALREADY_REVOKED',
    });

    expect(f.update).not.toHaveBeenCalled();
  });
});

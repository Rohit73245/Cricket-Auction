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
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  revokeLockedReplaySession,
} from './session-replay-revocation.policy.js';

vi.mock('./session-revalidation.policy.js', () => ({
  revalidateLockedSession: vi.fn(),
}));

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const OTHER_ID =
  '33333333-3333-4333-8333-333333333333';

const OLD_HASH = 'a'.repeat(64);
const CURRENT_HASH = 'b'.repeat(64);

const NOW = 1_800_000_000_000;

const SESSION: LockedSessionSnapshot =
  Object.freeze({
    sessionId: SESSION_ID,
    userId: USER_ID,
    createdAtMs: NOW - 120_000,
    expiresAtMs: NOW + 60_000,
    lastUsedAtMs: NOW - 10_000,
  });

function storedRow() {
  return {
    id: SESSION_ID,
    userId: USER_ID,
    refreshTokenHash: CURRENT_HASH,
    createdAt: new Date(SESSION.createdAtMs),
    expiresAt: new Date(SESSION.expiresAtMs),
    lastUsedAt: new Date(SESSION.lastUsedAtMs),
    revokedAt: null,
  };
}

function updatedRow() {
  return {
    ...storedRow(),
    revokedAt: new Date(NOW),
    updatedAt: new Date(NOW),
  };
}

function fixture() {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);

  const revalidate = vi.mocked(
    revalidateLockedSession,
  );

  revalidate.mockReset();

  revalidate.mockResolvedValue({
    kind: 'REPLAY',
    session: SESSION,
  });

  const findUnique = vi.fn()
    .mockResolvedValue(storedRow());

  const update = vi.fn()
    .mockResolvedValue(updatedRow());

  const historyCreate = vi.fn();
  const historyDelete = vi.fn();
  const userUpdate = vi.fn();
  const updateMany = vi.fn();

  const tx = {
    authSession: {
      findUnique: (args: {
        select?: { browserContextId?: boolean };
      }) => {
        if (args.select?.browserContextId === true) {
          return Promise.resolve({
        id: SESSION_ID,
        userId: USER_ID,
        browserContextId: null,
        refreshCookieSlot: null,
        refreshGeneration: null,
        isContextAuthoritative: false,
        creationOperationId: null,
          });
        }
        return Reflect.apply(findUnique, undefined, [args]);
      },
      update,
      updateMany,
    },
    authRefreshTokenHistory: {
      create: historyCreate,
      deleteMany: historyDelete,
    },
    user: {
      update: userUpdate,
    },
  } as unknown as Prisma.TransactionClient;

  const run = (
    session: LockedSessionSnapshot = SESSION,
    ...hashes: [] | [unknown]
  ) => revokeLockedReplaySession(
    tx,
    session,
    hashes.length === 0
      ? OLD_HASH
      : hashes[0],
  );

  return {
    tx,
    run,
    revalidate,
    findUnique,
    update,
    historyCreate,
    historyDelete,
    userUpdate,
    updateMany,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Locked replay revocation policy', () => {
  it('returns only the internal revoked outcome', async () => {
    const f = fixture();

    expect(await f.run()).toEqual({
      kind: 'REVOKED',
    });
  });

  it('returns an immutable outcome', async () => {
    const f = fixture();

    expect(Object.isFrozen(await f.run()))
      .toBe(true);
  });

  it('revalidates the exact presented hash', async () => {
    const f = fixture();

    await f.run();

    expect(f.revalidate).toHaveBeenCalledWith(
      f.tx,
      USER_ID,
      SESSION_ID,
      OLD_HASH,
      NOW,
    );
  });

  it('reads only the affected session', async () => {
    const f = fixture();

    await f.run();

    expect(f.findUnique).toHaveBeenCalledOnce();

    expect(f.findUnique.mock.calls[0][0].where)
      .toEqual({ id: SESSION_ID });
  });

  it('changes only revocation and update timestamps', async () => {
    const f = fixture();

    await f.run();

    expect(f.update).toHaveBeenCalledOnce();

    expect(f.update.mock.calls[0][0].data)
      .toEqual({
        revokedAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
  });

  it('uses a conditional update for the exact session', async () => {
    const f = fixture();

    await f.run();

    expect(f.update.mock.calls[0][0].where)
      .toEqual({
        id: SESSION_ID,
        userId: USER_ID,
        refreshTokenHash: CURRENT_HASH,
        browserContextId: null,
        AND: [
          { refreshCookieSlot: null },
          { creationOperationId: null },
        ],
        refreshGeneration: null,
        isContextAuthoritative: false,
        revokedAt: null,
        expiresAt: {
          gt: new Date(NOW),
        },
      });
  });

  it('preserves history, user and other sessions', async () => {
    const f = fixture();

    await f.run();

    expect(f.historyCreate).not.toHaveBeenCalled();
    expect(f.historyDelete).not.toHaveBeenCalled();
    expect(f.userUpdate).not.toHaveBeenCalled();
    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('does not mutate an invalid session', async () => {
    const f = fixture();

    f.revalidate.mockResolvedValue({
      kind: 'INVALID',
    });

    expect(await f.run()).toEqual({
      kind: 'INVALID',
    });

    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('does not revoke a tolerated duplicate', async () => {
    const f = fixture();

    f.revalidate.mockResolvedValue({
      kind: 'DUPLICATE',
      session: SESSION,
    });

    expect(await f.run()).toEqual({
      kind: 'DUPLICATE',
    });

    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects unexpected current classification', async () => {
    const f = fixture();

    f.revalidate.mockResolvedValue({
      kind: 'CURRENT',
      session: SESSION,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    { value: null },
    { value: undefined },
    { value: '' },
    { value: 'A'.repeat(64) },
    { value: 'a'.repeat(63) },
    { value: 'a'.repeat(65) },
    { value: 123 },
  ])('rejects malformed presented hash %#', async ({ value }) => {
    const f = fixture();

    await expect(
      f.run(SESSION, value),
    ).rejects.toThrow();

    expect(f.revalidate).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: 'invalid' },
    { userId: 'invalid' },
    { sessionId: null },
    { userId: undefined },
    { createdAtMs: 0 },
    { createdAtMs: NaN },
    { expiresAtMs: Infinity },
    { lastUsedAtMs: 1.5 },
    { expiresAtMs: SESSION.createdAtMs },
    { lastUsedAtMs: SESSION.createdAtMs - 1 },
    { lastUsedAtMs: SESSION.expiresAtMs },
    { expiresAtMs: 8_640_000_000_000_001 },
  ])('rejects malformed snapshot %#', async (patch) => {
    const f = fixture();

    const invalid = {
      ...SESSION,
      ...patch,
    } as LockedSessionSnapshot;

    await expect(f.run(invalid)).rejects.toThrow();

    expect(f.revalidate).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: OTHER_ID },
    { userId: OTHER_ID },
    { createdAtMs: SESSION.createdAtMs - 1 },
    { expiresAtMs: SESSION.expiresAtMs + 1 },
    { lastUsedAtMs: SESSION.lastUsedAtMs + 1 },
  ])('rejects changed locked snapshot %#', async (patch) => {
    const f = fixture();

    f.revalidate.mockResolvedValue({
      kind: 'REPLAY',
      session: {
        ...SESSION,
        ...patch,
      },
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a missing stored session', async () => {
    const f = fixture();

    f.findUnique.mockResolvedValue(null);

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    { id: OTHER_ID },
    { userId: OTHER_ID },
    { refreshTokenHash: OLD_HASH },
    { refreshTokenHash: 'invalid' },
    { revokedAt: new Date(NOW - 1) },
    { createdAt: new Date(0) },
    { expiresAt: new Date(NOW + 1) },
    { lastUsedAt: new Date(NOW - 1) },
    { createdAt: 'invalid' },
    { expiresAt: new Date(NaN) },
  ])('rejects inconsistent stored session %#', async (patch) => {
    const f = fixture();

    f.findUnique.mockResolvedValue({
      ...storedRow(),
      ...patch,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    SESSION.expiresAtMs,
    SESSION.expiresAtMs + 1,
  ])('does not revoke after expiry at %s', async (time) => {
    const f = fixture();

    vi.mocked(Date.now)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(time);

    expect(await f.run()).toEqual({
      kind: 'INVALID',
    });

    expect(f.update).not.toHaveBeenCalled();
  });

  it.each([
    NaN,
    Infinity,
    0,
    1.5,
    SESSION.lastUsedAtMs - 1,
    8_640_000_000_000_001,
  ])('rejects invalid revocation timestamp %#', async (time) => {
    const f = fixture();

    vi.mocked(Date.now)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(time);

    await expect(f.run()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it('uses fresh time after the stored session read', async () => {
    const f = fixture();

    const later = NOW + 100;

    vi.mocked(Date.now)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(later);

    f.update.mockResolvedValue({
      ...updatedRow(),
      revokedAt: new Date(later),
      updatedAt: new Date(later),
    });

    expect(await f.run()).toEqual({
      kind: 'REVOKED',
    });

    expect(f.update.mock.calls[0][0].data)
      .toEqual({
        revokedAt: new Date(later),
        updatedAt: new Date(later),
      });
  });

  it('propagates revalidation failure', async () => {
    const f = fixture();

    const failure = new Error('Synthetic failure');

    f.revalidate.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);

    expect(f.update).not.toHaveBeenCalled();
  });

  it('propagates session read failure', async () => {
    const f = fixture();

    const failure = new Error('Synthetic failure');

    f.findUnique.mockRejectedValue(failure);

    await expect(f.run()).rejects.toBe(failure);

    expect(f.update).not.toHaveBeenCalled();
  });

  it('propagates session update failure', async () => {
    const f = fixture();

    const failure = new Error('Synthetic failure');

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
    { refreshTokenHash: OLD_HASH },
    { refreshTokenHash: 'invalid' },
    { createdAt: new Date(0) },
    { expiresAt: new Date(NOW + 1) },
    { lastUsedAt: new Date(NOW) },
    { revokedAt: null },
    { revokedAt: new Date(NOW - 1) },
    { updatedAt: new Date(NOW - 1) },
    { updatedAt: 'invalid' },
    { revokedAt: new Date(NaN) },
  ])('rejects malformed update response %#', async (patch) => {
    const f = fixture();

    f.update.mockResolvedValue({
      ...updatedRow(),
      ...patch,
    });

    await expect(f.run()).rejects.toThrow();
  });
});

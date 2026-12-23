import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { createHash } from 'node:crypto';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  replaceLockedRefreshToken,
} from './session-rotation-mutation.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import {
  lockRefreshTokenHash,
  isRefreshTokenHashAvailable,
} from './session-transaction.policy.js';

vi.mock('./session-revalidation.policy.js', () => ({
  revalidateLockedSession: vi.fn(),
}));

vi.mock('./session-transaction.policy.js', () => ({
  lockRefreshTokenHash: vi.fn(),
  isRefreshTokenHashAvailable: vi.fn(),
}));

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const HISTORY_ID =
  '33333333-3333-4333-8333-333333333333';

const OTHER_ID =
  '44444444-4444-4444-8444-444444444444';

const NOW = 1_800_000_000_000;

const CREATED = NOW - 60_000;
const LAST_USED = NOW - 10_000;
const EXPIRES = NOW + 60_000;

const OLD_TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const NEW_TOKEN =
  Buffer.alloc(32, 2).toString('base64url');

function hash(token: string): string {
  return createHash('sha256')
    .update(token, 'utf8')
    .digest('hex');
}

const OLD_HASH = hash(OLD_TOKEN);
const NEW_HASH = hash(NEW_TOKEN);

const SESSION: LockedSessionSnapshot =
  Object.freeze({
    sessionId: SESSION_ID,
    userId: USER_ID,
    createdAtMs: CREATED,
    expiresAtMs: EXPIRES,
    lastUsedAtMs: LAST_USED,
  });

const lockHash = vi.mocked(
  lockRefreshTokenHash,
);

const available = vi.mocked(
  isRefreshTokenHashAvailable,
);

const revalidate = vi.mocked(
  revalidateLockedSession,
);

function fixture() {
  const events: string[] = [];

  const history = {
    id: HISTORY_ID,
    sessionId: SESSION_ID,
    tokenHash: OLD_HASH,
    consumedAt: new Date(NOW),
  };

  const updated = {
    id: SESSION_ID,
    userId: USER_ID,
    refreshTokenHash: NEW_HASH,
    createdAt: new Date(CREATED),
    expiresAt: new Date(EXPIRES),
    lastUsedAt: new Date(NOW),
    updatedAt: new Date(NOW),
    revokedAt: null,
  };

  const generate = vi.fn(() => {
    events.push('generate');

    return {
      token: NEW_TOKEN,
      tokenHash: NEW_HASH,
    };
  });

  const hashPresentedToken = vi.fn(
    (token: string) => {
      events.push('verify-generated-hash');
      return hash(token);
    },
  );

  const createHistory = vi.fn(async () => {
    events.push('insert-history');
    return history;
  });

  const updateSession = vi.fn(async () => {
    events.push('replace-session-hash');
    return updated;
  });

  lockHash.mockImplementation(async () => {
    events.push('lock-candidate-hash');
  });

  available.mockImplementation(async () => {
    events.push('check-candidate-hash');
    return true;
  });

  revalidate.mockImplementation(async () => {
    events.push('revalidate-session');

    return {
      kind: 'CURRENT',
      session: SESSION,
    };
  });

  const tx = {
    authRefreshTokenHistory: {
      create: createHistory,
    },
    authSession: {
      findUnique: vi.fn().mockResolvedValue({
        id: SESSION_ID,
        userId: USER_ID,
        browserContextId: null,
        refreshCookieSlot: null,
        refreshGeneration: null,
        isContextAuthoritative: false,
        creationOperationId: null,
      }),
      update: updateSession,
    },
  } as unknown as Prisma.TransactionClient;

  const refreshTokens = {
    generate,
    hashPresentedToken,
  } as unknown as RefreshTokenService;

  const run = (
    session: LockedSessionSnapshot = SESSION,
    ...presentedHashes: [] | [unknown]
  ) => replaceLockedRefreshToken(
    tx,
    refreshTokens,
    session,
    presentedHashes.length === 0
      ? OLD_HASH
      : presentedHashes[0],
  );

  return {
    events,
    history,
    updated,
    generate,
    hashPresentedToken,
    createHistory,
    updateSession,
    tx,
    run,
  };
}

describe('Atomic refresh-token mutation policy', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replaces the token and returns exact credentials', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      kind: 'ROTATED',
      credentials: {
        sessionId: SESSION_ID,
        userId: USER_ID,
        refreshToken: NEW_TOKEN,
        createdAt: new Date(CREATED).toISOString(),
        expiresAt: new Date(EXPIRES).toISOString(),
      },
    });

    expect(f.events).toEqual([
      'generate',
      'verify-generated-hash',
      'lock-candidate-hash',
      'check-candidate-hash',
      'revalidate-session',
      'insert-history',
      'replace-session-hash',
    ]);
  });

  it('returns immutable outcome and credentials', async () => {
    const f = fixture();
    const result = await f.run();

    expect(Object.isFrozen(result)).toBe(true);

    if (result.kind !== 'ROTATED') {
      throw new Error('Expected rotated outcome.');
    }

    expect(
      Object.isFrozen(result.credentials),
    ).toBe(true);
  });

  it('locks and checks the exact replacement hash', async () => {
    const f = fixture();

    await f.run();

    expect(lockHash).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      NEW_HASH,
    );

    expect(available).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      NEW_HASH,
    );

    expect(revalidate).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      USER_ID,
      SESSION_ID,
      OLD_HASH,
      NOW,
    );
  });

  it('preserves only the consumed hash in history', async () => {
    const f = fixture();

    await f.run();

    expect(
      f.createHistory,
    ).toHaveBeenCalledExactlyOnceWith({
      data: {
        sessionId: SESSION_ID,
        tokenHash: OLD_HASH,
        consumedAt: new Date(NOW),
      },
      select: {
        id: true,
        sessionId: true,
        tokenHash: true,
        consumedAt: true,
      },
    });
  });

  it('updates only the permitted session fields', async () => {
    const f = fixture();

    await f.run();

    expect(
      f.updateSession,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: SESSION_ID,
        userId: USER_ID,
        refreshTokenHash: OLD_HASH,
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
      },
      data: {
        refreshTokenHash: NEW_HASH,
        lastUsedAt: new Date(NOW),
        updatedAt: new Date(NOW),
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

  it('never passes plaintext tokens to database writes', async () => {
    const f = fixture();

    await f.run();

    const writes = JSON.stringify([
      f.createHistory.mock.calls,
      f.updateSession.mock.calls,
    ]);

    expect(writes).not.toContain(OLD_TOKEN);
    expect(writes).not.toContain(NEW_TOKEN);
    expect(writes).toContain(OLD_HASH);
    expect(writes).toContain(NEW_HASH);
  });

  it.each([
    { field: 'sessionId', value: '' },
    { field: 'sessionId', value: 'invalid' },
    { field: 'userId', value: '' },
    { field: 'userId', value: null },
  ])('rejects invalid identity %#', async ({
    field,
    value,
  }) => {
    const f = fixture();

    const session = {
      ...SESSION,
      [field]: value,
    } as LockedSessionSnapshot;

    await expect(
      f.run(session),
    ).rejects.toThrow();

    expect(f.generate).not.toHaveBeenCalled();
    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    { value: null },
    { value: undefined },
    { value: '' },
    { value: 123 },
    { value: 'a'.repeat(63) },
    { value: 'A'.repeat(64) },
    { value: 'g'.repeat(64) },
  ])('rejects malformed presented hash %#', async ({
    value,
  }) => {
    const f = fixture();

    await expect(
      f.run(SESSION, value),
    ).rejects.toThrow();

    expect(f.generate).not.toHaveBeenCalled();
    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    { token: '', tokenHash: NEW_HASH },
    { token: 'invalid', tokenHash: NEW_HASH },
    { token: NEW_TOKEN, tokenHash: '' },
    { token: NEW_TOKEN, tokenHash: 'A'.repeat(64) },
    { token: NEW_TOKEN, tokenHash: OLD_HASH },
    { token: OLD_TOKEN, tokenHash: OLD_HASH },
    { token: NEW_TOKEN, tokenHash: 'a'.repeat(64) },
  ])('rejects invalid generated credentials %#', async (
    generated,
  ) => {
    const f = fixture();

    f.generate.mockReturnValueOnce(generated);

    await expect(f.run()).rejects.toThrow();

    expect(lockHash).not.toHaveBeenCalled();
    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it('rejects an unavailable replacement hash', async () => {
    const f = fixture();

    available.mockResolvedValueOnce(false);

    await expect(f.run()).rejects.toThrow();

    expect(revalidate).not.toHaveBeenCalled();
    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it('returns invalid when locked revalidation rejects the session', async () => {
    const f = fixture();

    revalidate.mockResolvedValueOnce({
      kind: 'INVALID',
    });

    expect(await f.run()).toEqual({
      kind: 'INVALID',
    });

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    'DUPLICATE',
    'REPLAY',
  ] as const)('rejects unexpected %s classification', async (
    kind,
  ) => {
    const f = fixture();

    revalidate.mockResolvedValueOnce({
      kind,
      session: SESSION,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'sessionId', value: OTHER_ID },
    { field: 'userId', value: OTHER_ID },
    { field: 'createdAtMs', value: CREATED - 1 },
    { field: 'expiresAtMs', value: EXPIRES + 1 },
    { field: 'lastUsedAtMs', value: LAST_USED + 1 },
  ])('rejects changed locked session state %#', async ({
    field,
    value,
  }) => {
    const f = fixture();

    revalidate.mockResolvedValueOnce({
      kind: 'CURRENT',
      session: {
        ...SESSION,
        [field]: value,
      },
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it('uses fresh time after waiting for the hash lock', async () => {
    const f = fixture();

    lockHash.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(EXPIRES);
    });

    revalidate.mockResolvedValueOnce({
      kind: 'INVALID',
    });

    expect(await f.run()).toEqual({
      kind: 'INVALID',
    });

    expect(revalidate).toHaveBeenCalledWith(
      f.tx,
      USER_ID,
      SESSION_ID,
      OLD_HASH,
      EXPIRES,
    );

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    EXPIRES,
    EXPIRES + 1,
  ])('rejects expiry before mutation at %s', async (
    timestamp,
  ) => {
    const f = fixture();

    vi.mocked(Date.now)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(timestamp);

    expect(await f.run()).toEqual({
      kind: 'INVALID',
    });

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    NaN,
    Infinity,
    NOW + 0.5,
    LAST_USED - 1,
    8_640_000_000_000_001,
  ])('rejects invalid mutation timestamp %#', async (
    timestamp,
  ) => {
    const f = fixture();

    vi.mocked(Date.now)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(timestamp);

    await expect(f.run()).rejects.toThrow();

    expect(f.createHistory).not.toHaveBeenCalled();
    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    'generation',
    'hash-verification',
    'advisory-lock',
    'availability-check',
    'revalidation',
    'history-insertion',
  ])('propagates %s failure without updating session', async (
    stage,
  ) => {
    const f = fixture();
    const failure = new Error('Synthetic failure.');

    switch (stage) {
      case 'generation':
        f.generate.mockImplementationOnce(() => {
          throw failure;
        });
        break;

      case 'hash-verification':
        f.hashPresentedToken.mockImplementationOnce(() => {
          throw failure;
        });
        break;

      case 'advisory-lock':
        lockHash.mockRejectedValueOnce(failure);
        break;

      case 'availability-check':
        available.mockRejectedValueOnce(failure);
        break;

      case 'revalidation':
        revalidate.mockRejectedValueOnce(failure);
        break;

      case 'history-insertion':
        f.createHistory.mockRejectedValueOnce(failure);
        break;
    }

    await expect(f.run()).rejects.toBe(failure);

    expect(f.updateSession).not.toHaveBeenCalled();

    if (stage !== 'history-insertion') {
      expect(f.createHistory).not.toHaveBeenCalled();
    }
  });

  it('propagates session update failure after history insertion', async () => {
    const f = fixture();

    const failure = new Error(
      'Synthetic update failure.',
    );

    f.updateSession.mockRejectedValueOnce(failure);

    await expect(f.run()).rejects.toBe(failure);

    expect(f.createHistory).toHaveBeenCalledTimes(1);
    expect(f.updateSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    { field: 'id', value: 'invalid' },
    { field: 'sessionId', value: OTHER_ID },
    { field: 'tokenHash', value: NEW_HASH },
    { field: 'consumedAt', value: new Date(NOW + 1) },
    { field: 'consumedAt', value: new Date(NaN) },
    { field: 'consumedAt', value: NOW },
  ])('rejects malformed history response %#', async ({
    field,
    value,
  }) => {
    const f = fixture();

    f.createHistory.mockResolvedValueOnce({
      ...f.history,
      [field]: value,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'id', value: OTHER_ID },
    { field: 'userId', value: OTHER_ID },
    { field: 'refreshTokenHash', value: OLD_HASH },
    { field: 'revokedAt', value: new Date(NOW) },
    { field: 'createdAt', value: new Date(CREATED + 1) },
    { field: 'expiresAt', value: new Date(EXPIRES + 1) },
    { field: 'lastUsedAt', value: new Date(NOW + 1) },
    { field: 'updatedAt', value: new Date(NOW + 1) },
    { field: 'createdAt', value: new Date(NaN) },
    { field: 'expiresAt', value: EXPIRES },
    { field: 'lastUsedAt', value: null },
    { field: 'updatedAt', value: NOW },
  ])('rejects malformed updated session %#', async ({
    field,
    value,
  }) => {
    const f = fixture();

    f.updateSession.mockResolvedValueOnce({
      ...f.updated,
      [field]: value,
    });

    await expect(f.run()).rejects.toThrow();

    expect(f.createHistory).toHaveBeenCalledTimes(1);
    expect(f.updateSession).toHaveBeenCalledTimes(1);
  });
});

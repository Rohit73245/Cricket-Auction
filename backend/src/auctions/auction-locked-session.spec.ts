import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  lockSessionUser,
  lockAuthSession,
} from '../auth/session/session-transaction.policy.js';

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

vi.mock(
  '../auth/session/session-transaction.policy.js',
  () => ({
    lockSessionUser: vi.fn(),
    lockAuthSession: vi.fn(),
  }),
);

const USER = '00000000-0000-4000-8000-000000000001';
const SESSION = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';

const NOW = Date.now();

function evidence(): AuthenticatedSession {
  return {
    identity: {
      userId: USER,
      sessionId: SESSION,
      expiresAt: Math.floor(NOW / 1000) + 600,
    },
    session: {
      userId: USER,
      sessionId: SESSION,
    },
  } as AuthenticatedSession;
}

function storedSession() {
  return {
    id: SESSION,
    userId: USER,
    createdAt: new Date(NOW - 60000),
    expiresAt: new Date(NOW + 600000),
    lastUsedAt: new Date(NOW - 30000),
    updatedAt: new Date(NOW - 30000),
    revokedAt: null as Date | null,
  };
}

const userRead = vi.fn();
const sessionRead = vi.fn();

const tx = {
  user: { findUnique: userRead },
  authSession: { findUnique: sessionRead },
} as unknown as Prisma.TransactionClient;

describe('Locked auction session validation', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockSessionUser).mockResolvedValue(true);
    vi.mocked(lockAuthSession).mockResolvedValue(true);

    userRead.mockResolvedValue({
      id: USER,
      emailVerifiedAt: new Date(NOW - 100000),
    });

    sessionRead.mockResolvedValue(storedSession());
  });

  it('returns verified immutable actor', async () => {
    const actor = await lockAndValidateAuctionActor(
      tx, evidence(),
    );

    expect(actor).toEqual({
      userId: USER,
      sessionId: SESSION,
      emailVerified: true,
      sessionExpiresAt: NOW + 600000,
    });

    expect(Object.isFrozen(actor)).toBe(true);
  });

  it('locks user before session before reading', async () => {
    await lockAndValidateAuctionActor(tx, evidence());

    expect(lockSessionUser).toHaveBeenCalledWith(tx, USER);

    expect(lockAuthSession).toHaveBeenCalledWith(
      tx, USER, SESSION,
    );

    expect(
      vi.mocked(lockSessionUser).mock.invocationCallOrder[0]!,
    ).toBeLessThan(
      vi.mocked(lockAuthSession).mock.invocationCallOrder[0]!,
    );

    expect(
      vi.mocked(lockAuthSession).mock.invocationCallOrder[0]!,
    ).toBeLessThan(
      sessionRead.mock.invocationCallOrder[0]!,
    );
  });

  it('preserves unverified account status', async () => {
    userRead.mockResolvedValue({
      id: USER,
      emailVerifiedAt: null,
    });

    const actor = await lockAndValidateAuctionActor(
      tx, evidence(),
    );

    expect(actor.emailVerified).toBe(false);
  });

  it('rejects missing user lock', async () => {
    vi.mocked(lockSessionUser).mockResolvedValue(false);

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();

    expect(lockAuthSession).not.toHaveBeenCalled();
  });

  it('rejects missing session lock', async () => {
    vi.mocked(lockAuthSession).mockResolvedValue(false);

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();

    expect(sessionRead).not.toHaveBeenCalled();
  });

  it('rejects missing user', async () => {
    userRead.mockResolvedValue(null);

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();
  });

  it('rejects missing session', async () => {
    sessionRead.mockResolvedValue(null);

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();
  });

  it.each([
    ['revoked session', {
      revokedAt: new Date(NOW - 1000),
    }],
    ['expired session', {
      expiresAt: new Date(NOW - 1000),
    }],
    ['wrong user', {
      userId: OTHER,
    }],
    ['wrong session', {
      id: OTHER,
    }],
    ['invalid timestamp', {
      createdAt: new Date(NaN),
    }],
    ['future update', {
      updatedAt: new Date(NOW + 600000),
    }],
    ['invalid timestamp ordering', {
      lastUsedAt: new Date(NOW - 120000),
    }],
  ])('rejects %s', async (_name, changes) => {
    sessionRead.mockResolvedValue({
      ...storedSession(),
      ...changes,
    });

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();
  });

  it('rejects mismatched authentication evidence', async () => {
    const original = evidence();

    await expect(
      lockAndValidateAuctionActor(tx, {
        ...original,
        session: {
          ...original.session,
          userId: OTHER,
        },
      }),
    ).rejects.toThrow();

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it('rejects expired access token', async () => {
    const original = evidence();

    await expect(
      lockAndValidateAuctionActor(tx, {
        ...original,
        identity: {
          ...original.identity,
          expiresAt: Math.floor(NOW / 1000) - 1,
        },
      }),
    ).rejects.toThrow();

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it('rechecks access expiry after waiting for locks', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(NOW);

      vi.mocked(lockAuthSession).mockImplementation(
        async () => {
          vi.setSystemTime(NOW + 2000);
          return true;
        },
      );

      const original = evidence();

      await expect(
        lockAndValidateAuctionActor(tx, {
          ...original,
          identity: {
            ...original.identity,
            expiresAt: Math.floor(NOW / 1000) + 1,
          },
        }),
      ).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects future email verification', async () => {
    userRead.mockResolvedValue({
      id: USER,
      emailVerifiedAt: new Date(NOW + 600000),
    });

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow();
  });

  it('propagates database lock failure', async () => {
    vi.mocked(lockSessionUser).mockRejectedValue(
      new Error('Lock timeout'),
    );

    await expect(
      lockAndValidateAuctionActor(tx, evidence()),
    ).rejects.toThrow('Lock timeout');

    expect(sessionRead).not.toHaveBeenCalled();
  });
});

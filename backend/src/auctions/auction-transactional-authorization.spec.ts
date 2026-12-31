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
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

const HOST = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const AUCTION = '00000000-0000-4000-8000-000000000004';
const TEAM = '00000000-0000-4000-8000-000000000005';
const SESSION = '00000000-0000-4000-8000-000000000006';

const raw = vi.fn();
const auctionRead = vi.fn();
const membershipRead = vi.fn();
const teamRead = vi.fn();
const ownedTeamRead = vi.fn();

const tx = {
  $queryRaw: raw,
  auction: {
    findUnique: auctionRead,
  },
  auctionMembership: {
    findUnique: membershipRead,
  },
  auctionTeam: {
    findUnique: teamRead,
    findFirst: ownedTeamRead,
  },
} as unknown as Prisma.TransactionClient;

function evidence(): AuthenticatedSession {
  return {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    },
    session: {
      userId: HOST,
      sessionId: SESSION,
    },
  } as AuthenticatedSession;
}

function actor(userId = HOST, emailVerified = true) {
  vi.mocked(lockAndValidateAuctionActor)
    .mockResolvedValue({
      userId,
      sessionId: SESSION,
      emailVerified,
      sessionExpiresAt: Date.now() + 600000,
    });
}

function auction(hostUserId: string | null = HOST) {
  auctionRead.mockResolvedValue({
    id: AUCTION,
    hostUserId,
    visibility: 'PRIVATE',
  });
}

function authorizeHost() {
  return authorizeAuctionTransaction(tx, evidence(), {
    auctionId: AUCTION,
    permission: 'INITIALIZE',
  });
}

function bid() {
  return authorizeAuctionTransaction(tx, evidence(), {
    auctionId: AUCTION,
    permission: 'BID',
    teamId: TEAM,
  });
}

describe('Transactional auction authorization', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    actor();
    auction();

    raw.mockResolvedValueOnce([{ id: AUCTION }]);
    raw.mockResolvedValueOnce([{ id: TEAM }]);

    membershipRead.mockResolvedValue(null);
    ownedTeamRead.mockResolvedValue(null);

    teamRead.mockResolvedValue({
      id: TEAM,
      auctionId: AUCTION,
      ownerUserId: OWNER,
    });
  });

  it('authorizes verified host initialization', async () => {
    const result = await authorizeHost();

    expect(result.userId).toBe(HOST);
    expect(result.auctionId).toBe(AUCTION);
    expect(result.permission).toBe('INITIALIZE');
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('validates session before locking auction', async () => {
    await authorizeHost();

    expect(
      vi.mocked(lockAndValidateAuctionActor)
        .mock.invocationCallOrder[0]!,
    ).toBeLessThan(raw.mock.invocationCallOrder[0]!);
  });

  it('rejects unrelated host mutation', async () => {
    actor(OTHER);
    await expect(authorizeHost()).rejects.toThrow();
  });

  it('rejects unverified host', async () => {
    actor(HOST, false);
    await expect(authorizeHost()).rejects.toThrow();
  });

  it('rejects unassigned auction', async () => {
    auction(null);
    await expect(authorizeHost()).rejects.toThrow();
  });

  it('rejects unavailable auction lock', async () => {
    raw.mockReset();
    raw.mockResolvedValue([]);

    await expect(authorizeHost()).rejects.toThrow();
    expect(auctionRead).not.toHaveBeenCalled();
  });

  it('rejects missing auction record', async () => {
    auctionRead.mockResolvedValue(null);
    await expect(authorizeHost()).rejects.toThrow();
  });

  it('rejects invalid session before auction access', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockRejectedValue(new Error('Invalid session'));

    await expect(authorizeHost()).rejects.toThrow();
    expect(raw).not.toHaveBeenCalled();
  });

  it('authorizes assigned team owner bidding', async () => {
    actor(OWNER);

    const result = await bid();

    expect(result.teamId).toBe(TEAM);
    expect(result.userId).toBe(OWNER);
  });

  it('rejects another team owner', async () => {
    actor(OTHER);
    await expect(bid()).rejects.toThrow();
  });

  it('rejects host bidding without ownership', async () => {
    await expect(bid()).rejects.toThrow();
  });

  it('rejects missing bid team', async () => {
    await expect(
      authorizeAuctionTransaction(tx, evidence(), {
        auctionId: AUCTION,
        permission: 'BID',
      }),
    ).rejects.toThrow();

    expect(raw).not.toHaveBeenCalled();
  });

  it('rejects cross-auction team', async () => {
    actor(OWNER);

    teamRead.mockResolvedValue({
      id: TEAM,
      auctionId: OTHER,
      ownerUserId: OWNER,
    });

    await expect(bid()).rejects.toThrow();
  });

  it('rejects missing team lock', async () => {
    actor(OWNER);

    raw.mockReset();
    raw.mockResolvedValueOnce([{ id: AUCTION }]);
    raw.mockResolvedValueOnce([]);

    await expect(bid()).rejects.toThrow();
    expect(teamRead).not.toHaveBeenCalled();
  });

  it('rejects mismatched membership identity', async () => {
    membershipRead.mockResolvedValue({
      auctionId: AUCTION,
      userId: OTHER,
      role: 'CO_HOST',
    });

    await expect(authorizeHost()).rejects.toThrow();
  });

  it('rejects automatic co-host mutation', async () => {
    actor(OTHER);

    membershipRead.mockResolvedValue({
      auctionId: AUCTION,
      userId: OTHER,
      role: 'CO_HOST',
    });

    await expect(authorizeHost()).rejects.toThrow();
  });

  it('permits private spectator membership', async () => {
    actor(OTHER);

    membershipRead.mockResolvedValue({
      auctionId: AUCTION,
      userId: OTHER,
      role: 'SPECTATOR',
    });

    await expect(
      authorizeAuctionTransaction(tx, evidence(), {
        auctionId: AUCTION,
        permission: 'WATCH',
      }),
    ).resolves.toMatchObject({
      permission: 'WATCH',
    });
  });

  it('permits private team owner observation', async () => {
    actor(OWNER);

    ownedTeamRead.mockResolvedValue({
      auctionId: AUCTION,
      ownerUserId: OWNER,
    });

    await expect(
      authorizeAuctionTransaction(tx, evidence(), {
        auctionId: AUCTION,
        permission: 'WATCH',
      }),
    ).resolves.toMatchObject({
      userId: OWNER,
    });
  });

  it('rejects unrelated private observation', async () => {
    actor(OTHER);

    await expect(
      authorizeAuctionTransaction(tx, evidence(), {
        auctionId: AUCTION,
        permission: 'WATCH',
      }),
    ).rejects.toThrow();
  });

  it('rejects invalid auction identity', async () => {
    await expect(
      authorizeAuctionTransaction(tx, evidence(), {
        auctionId: 'invalid',
        permission: 'INITIALIZE',
      }),
    ).rejects.toThrow();

    expect(raw).not.toHaveBeenCalled();
  });

  it('rejects access expiry during auction locking', async () => {
    vi.useFakeTimers();

    try {
      const auth = evidence();

      raw.mockReset();
      raw.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 601000);
        return [{ id: AUCTION }];
      });

      await expect(
        authorizeAuctionTransaction(tx, auth, {
          auctionId: AUCTION,
          permission: 'INITIALIZE',
        }),
      ).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects database session expiry during auction locking', async () => {
    vi.useFakeTimers();

    try {
      const auth = evidence();
      const now = Date.now();

      vi.mocked(lockAndValidateAuctionActor)
        .mockResolvedValue({
          userId: HOST,
          sessionId: SESSION,
          emailVerified: true,
          sessionExpiresAt: now + 1000,
        });

      raw.mockReset();
      raw.mockImplementationOnce(async () => {
        vi.setSystemTime(now + 2000);
        return [{ id: AUCTION }];
      });

      await expect(
        authorizeAuctionTransaction(tx, auth, {
          auctionId: AUCTION,
          permission: 'INITIALIZE',
        }),
      ).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects malformed session expiry evidence', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        userId: HOST,
        sessionId: SESSION,
        emailVerified: true,
        sessionExpiresAt: NaN,
      });

    await expect(authorizeHost()).rejects.toThrow();
  });

  it('fails closed on database errors', async () => {
    auctionRead.mockRejectedValue(
      new Error('Database unavailable'),
    );

    await expect(authorizeHost()).rejects.toThrow(
      'Database unavailable',
    );
  });
});

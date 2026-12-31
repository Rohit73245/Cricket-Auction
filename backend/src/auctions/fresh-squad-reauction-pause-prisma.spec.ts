import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  controlAuthorizedFreshSquadReauctionPause,
} from './fresh-squad-reauction-pause-prisma.js';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  eligibility: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFreshSquadReauctionEligibility: mocks.eligibility,
}));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const NOW = 1800000000000;
const auctionId = id(1);
const roundId = id(2);
const attemptId = id(3);
const playerId = id(4);
const hostId = id(5);
const sessionId = id(6);
const leadingTeamId = id(7);
const leadingBidId = id(8);

function fixture(action: 'PAUSE' | 'RESUME' = 'PAUSE') {
  const paused = action === 'RESUME';

  const pausedAt = new Date(NOW - 60000);

  const startedAt = new Date(
    paused ? NOW - 75000 : NOW - 15000,
  );

  const deadline = new Date(
    paused ? NOW - 45000 : NOW + 15000,
  );

  const auction = {
    id: auctionId,
    hostUserId: hostId,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: paused ? 'PAUSED' : 'ACTIVE',
    phase: 'BIDDING',
    rulebookId: id(20),
    datasetId: id(21),
    configurationLockedAt: new Date(NOW - 500000),
    queueFinalizedAt: new Date(NOW - 400000),
    preparationEndsAt: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    emergencyPausedAt: paused ? pausedAt : null,
    emergencyPauseRemainingMs: paused ? 15000 : null,
    emergencyPausePhase: paused ? 'BIDDING' : null,
    emergencyPausePlayerId: paused ? playerId : null,
  };

  const round = {
    id: roundId,
    auctionId,
    status: 'ACTIVE',
    finalizedAt: new Date(NOW - 100000),
    startedAt,
    completedAt: null,
  };

  const attempt = {
    id: attemptId,
    auctionId,
    roundId,
    auctionPlayerId: playerId,
    status: 'LIVE',
    basePrice: new Prisma.Decimal('100.00'),
    soldPrice: null,
    teamId: null,
    biddingStartedAt: startedAt,
    biddingEndsAt: deadline,
    completedAt: null,
  };

  const original = {
    id: playerId,
    auctionId,
    status: 'UNSOLD',
    teamId: null,
    soldPrice: null,
    basePrice: new Prisma.Decimal('100.00'),
  };

  const actor = {
    auctionId,
    permission: 'CONTROL',
    teamId: null,
    userId: hostId,
    sessionId,
    emailVerified: true,
    sessionExpiresAt: NOW + 300000,
  };

  const authenticated = {
    identity: {
      userId: hostId,
      sessionId,
      expiresAt: Math.floor(NOW / 1000) + 300,
    },
  } as unknown as AuthenticatedSession;

  const verified = {
    auctionId,
    activeState: {
      auctionId,
      roundId,
      liveAttemptId: attemptId,
      auctionPlayerId: playerId,
      expired: false,
      leadingTeamId,
      highestBid: '150.00',
      queue: {
        biddingEndsAtMs: NOW + 15000,
      },
      bids: {
        leadingBidId,
        validBidCount: 1,
      },
    },
  };

  mocks.authorize.mockResolvedValue(actor);
  mocks.eligibility.mockResolvedValue(verified);

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue([round]),
      updateMany: vi.fn(),
    },
    reauctionAttempt: {
      findMany: vi.fn().mockResolvedValue([attempt]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionPlayer: {
      count: vi.fn().mockResolvedValue(0),
      findFirst: vi.fn().mockResolvedValue(original),
      updateMany: vi.fn(),
    },
    auctionTeam: {
      updateMany: vi.fn(),
    },
    bid: {
      findMany: vi.fn().mockResolvedValue([{
        id: leadingBidId,
        auctionId,
        auctionPlayerId: playerId,
        reauctionAttemptId: attemptId,
        teamId: leadingTeamId,
        amount: new Prisma.Decimal('150.00'),
        status: 'VALID',
        createdAt: new Date(
          paused ? NOW - 65000 : NOW - 5000,
        ),
      }]),
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (fn: (client: typeof tx) => unknown) => fn(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  const request = {
    auctionId,
    roundId,
    attemptId,
    action,
  };

  return {
    auction, round, attempt, original,
    actor, authenticated, verified,
    tx, transaction, prisma, request,
    execute: () => controlAuthorizedFreshSquadReauctionPause(
      prisma, authenticated, request,
    ),
  };
}

describe('authorized reauction emergency control', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('captures the exact remaining timer', async () => {
    const f = fixture();

    expect(await f.execute()).toMatchObject({
      status: 'PAUSED',
      remainingMs: 15000,
      emergencyPausePlayerId: playerId,
      attemptId,
      leadingTeamId,
      highestBid: '150.00',
      leadingBidId,
    });

    expect(f.tx.auction.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: auctionId,
        status: 'ACTIVE',
        emergencyPausedAt: null,
      }),
      data: {
        status: 'PAUSED',
        emergencyPausedAt: new Date(NOW),
        emergencyPauseRemainingMs: 15000,
        emergencyPausePhase: 'BIDDING',
        emergencyPausePlayerId: playerId,
      },
    });
  });

  it('preserves the historical deadline while paused', async () => {
    const f = fixture();

    await f.execute();

    expect(f.tx.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();
  });

  it('restores the exact deadline after a long pause', async () => {
    const f = fixture('RESUME');

    expect(await f.execute()).toMatchObject({
      status: 'ACTIVE',
      remainingMs: 15000,
      biddingEndsAt: new Date(NOW + 15000).toISOString(),
      leadingTeamId,
      highestBid: '150.00',
      leadingBidId,
    });

    expect(f.tx.reauctionAttempt.updateMany)
      .toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: attemptId,
          auctionId,
          roundId,
          status: 'LIVE',
          biddingEndsAt: f.attempt.biddingEndsAt,
        }),
        data: {
          biddingEndsAt: new Date(NOW + 15000),
        },
      });
  });

  it('clears pause metadata during resume', async () => {
    const f = fixture('RESUME');

    await f.execute();

    expect(f.tx.auction.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        status: 'PAUSED',
        emergencyPauseRemainingMs: 15000,
        emergencyPausePlayerId: playerId,
      }),
      data: {
        status: 'ACTIVE',
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
      },
    });
  });

  it.each(['PAUSE', 'RESUME'] as const)(
    'preserves bids, purses and original results during %s',
    async action => {
      const f = fixture(action);

      await f.execute();

      expect(f.tx.bid.create).not.toHaveBeenCalled();
      expect(f.tx.bid.updateMany).not.toHaveBeenCalled();
      expect(f.tx.bid.deleteMany).not.toHaveBeenCalled();
      expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
      expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
      expect(f.tx.reauctionRound.updateMany).not.toHaveBeenCalled();
    },
  );

  it('uses host CONTROL permission and serializable isolation', async () => {
    const f = fixture();

    await f.execute();

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      { auctionId, permission: 'CONTROL' },
    );

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    expect(
      f.tx.$executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.authorize.mock.invocationCallOrder[0],
    );
  });

  it('rejects authorization denial before writes', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(
      new Error('CONTROL denied'),
    );

    await expect(f.execute()).rejects.toThrow('CONTROL denied');

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a non-host', async () => {
    const f = fixture();

    f.auction.hostUserId = id(99);

    await expect(f.execute()).rejects.toThrow(
      'requires the host',
    );

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { permission: 'BID' },
    { teamId: id(99) },
    { emailVerified: false },
    { auctionId: id(99) },
    { userId: id(99) },
    { sessionId: id(99) },
    { sessionExpiresAt: NOW },
  ])('rejects invalid host authority %j', async patch => {
    const f = fixture();

    mocks.authorize.mockResolvedValue({
      ...f.actor,
      ...patch,
    });

    await expect(f.execute()).rejects.toThrow(
      'Invalid or expired reauction host authority',
    );

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a foreign active round', async () => {
    const f = fixture();

    f.round.id = id(99);

    await expect(f.execute()).rejects.toThrow(
      'invalid active round',
    );
  });

  it('rejects multiple active rounds', async () => {
    const f = fixture();

    f.tx.reauctionRound.findMany.mockResolvedValue([
      f.round, f.round,
    ]);

    await expect(f.execute()).rejects.toThrow(
      'invalid active round',
    );
  });

  it('rejects an original LIVE player', async () => {
    const f = fixture();

    f.tx.auctionPlayer.count.mockResolvedValue(1);

    await expect(f.execute()).rejects.toThrow(
      'invalid live attempt identity',
    );
  });

  it('rejects a foreign attempt', async () => {
    const f = fixture();

    f.attempt.roundId = id(99);

    await expect(f.execute()).rejects.toThrow(
      'invalid live attempt identity',
    );
  });

  it('rejects a changed original result', async () => {
    const f = fixture();

    f.original.status = 'SOLD';

    await expect(f.execute()).rejects.toThrow(
      'invalid original player reference',
    );
  });

  it('rejects a changed base price', async () => {
    const f = fixture();

    f.original.basePrice = new Prisma.Decimal('200.00');

    await expect(f.execute()).rejects.toThrow(
      'invalid original player reference',
    );
  });

  it('rejects an expired attempt before pause', async () => {
    const f = fixture();

    f.verified.activeState.expired = true;

    await expect(f.execute()).rejects.toThrow(
      'authoritative live state mismatch',
    );

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a mismatched authoritative deadline', async () => {
    const f = fixture();

    f.verified.activeState.queue.biddingEndsAtMs += 1;

    await expect(f.execute()).rejects.toThrow(
      'authoritative live state mismatch',
    );
  });

  it('rejects a duplicate pause', async () => {
    const f = fixture();

    f.auction.status = 'PAUSED';

    await expect(f.execute()).rejects.toThrow(
      'invalid parent auction state',
    );
  });

  it('rejects a duplicate resume', async () => {
    const f = fixture('RESUME');

    f.auction.status = 'ACTIVE';

    await expect(f.execute()).rejects.toThrow(
      'invalid parent auction state',
    );
  });

  it('rejects bids created during a persisted pause', async () => {
    const f = fixture('RESUME');

    f.tx.bid.count.mockResolvedValue(1);

    await expect(f.execute()).rejects.toThrow(
      'unexpected bid during emergency pause',
    );

    expect(f.tx.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects corrupted remaining milliseconds', async () => {
    const f = fixture('RESUME');

    f.auction.emergencyPauseRemainingMs = 14999;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a failed pause compare-and-set', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValue({ count: 0 });

    await expect(f.execute()).rejects.toThrow(
      'pause compare-and-set failed',
    );
  });

  it('rejects a failed resume timer compare-and-set', async () => {
    const f = fixture('RESUME');

    f.tx.reauctionAttempt.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.execute()).rejects.toThrow(
      'resume timer compare-and-set failed',
    );

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('propagates a failed resume parent compare-and-set', async () => {
    const f = fixture('RESUME');

    f.tx.auction.updateMany.mockResolvedValue({ count: 0 });

    await expect(f.execute()).rejects.toThrow(
      'resume parent compare-and-set failed',
    );
  });

  it('rejects a mismatched post-resume attempt', async () => {
    const f = fixture('RESUME');

    f.verified.activeState.liveAttemptId = id(99);

    await expect(f.execute()).rejects.toThrow(
      'post-resume integrity verification failed',
    );
  });

  it('propagates post-resume reconciliation failure', async () => {
    const f = fixture('RESUME');

    mocks.eligibility.mockRejectedValue(
      new Error('reconciliation failed'),
    );

    await expect(f.execute()).rejects.toThrow(
      'reconciliation failed',
    );
  });

  it('rejects authority expiry before transaction completion', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockImplementation(async () => {
      f.actor.sessionExpiresAt = NOW;
      return { count: 1 };
    });

    await expect(f.execute()).rejects.toThrow(
      'Invalid or expired reauction host authority',
    );
  });

  it('rejects deletion of a bid during resume', async () => {
    const f = fixture('RESUME');

    f.tx.bid.findMany
      .mockResolvedValueOnce(
        await f.tx.bid.findMany(),
      )
      .mockResolvedValueOnce([]);

    await expect(f.execute()).rejects.toThrow(
      'bid history changed during resume',
    );
  });

  it('rejects a different post-resume winning bid', async () => {
    const f = fixture('RESUME');

    f.verified.activeState.bids.leadingBidId = id(99);

    await expect(f.execute()).rejects.toThrow(
      'post-resume winning bid mismatch',
    );
  });

  it('rejects a changed post-resume highest amount', async () => {
    const f = fixture('RESUME');

    f.verified.activeState.highestBid = '200.00';

    await expect(f.execute()).rejects.toThrow(
      'post-resume winning bid mismatch',
    );
  });

  it('rejects a changed post-resume valid bid count', async () => {
    const f = fixture('RESUME');

    f.verified.activeState.bids.validBidCount = 2;

    await expect(f.execute()).rejects.toThrow(
      'post-resume winning bid mismatch',
    );
  });

  it('returns an immutable result', async () => {
    const f = fixture();

    expect(Object.isFrozen(await f.execute())).toBe(true);
  });
});

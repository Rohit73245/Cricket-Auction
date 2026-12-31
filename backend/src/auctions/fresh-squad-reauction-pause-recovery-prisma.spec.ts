import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readLockedPausedFreshSquadReauction,
} from './fresh-squad-reauction-pause-recovery-prisma.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const auctionId = id(1);
const roundId = id(2);
const attemptId = id(3);
const playerId = id(4);
const teamId = id(5);
const secondTeamId = id(6);
const bidId = id(7);

const money = (value: string) => ({
  toFixed: () => value,
});

function fixture() {
  const auction = {
    id: auctionId,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: 'PAUSED',
    phase: 'BIDDING',

    rulebookId: id(10),
    datasetId: id(11),

    configurationLockedAt: new Date(1000),
    queueFinalizedAt: new Date(2000),

    emergencyPausedAt: new Date(20000),
    emergencyPauseRemainingMs: 15000,
    emergencyPausePhase: 'BIDDING',
    emergencyPausePlayerId: playerId,

    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    preparationEndsAt: null,
  };

  const round = {
    id: roundId,
    auctionId,
    status: 'ACTIVE',
    finalizedAt: new Date(3000),
    startedAt: new Date(5000),
    completedAt: null,
  };

  const attempt = {
    id: attemptId,
    auctionId,
    roundId,
    auctionPlayerId: playerId,
    status: 'LIVE',

    basePrice: money('100.00'),

    biddingStartedAt: new Date(5000),
    biddingEndsAt: new Date(35000),

    completedAt: null,
    soldPrice: null,
    teamId: null,
  };

  const original = {
    id: playerId,
    auctionId,
    status: 'UNSOLD',
    teamId: null,
    soldPrice: null,
    basePrice: money('100.00'),
  };

  const teams = [
    {
      id: teamId,
      auctionId,
      squadCompletedAt: null,
    },
    {
      id: secondTeamId,
      auctionId,
      squadCompletedAt: null,
    },
  ];

  const bid = {
    id: bidId,
    auctionId,
    auctionPlayerId: playerId,
    reauctionAttemptId: attemptId,
    teamId,
    amount: money('150.00'),
    status: 'VALID',
    createdAt: new Date(15000),
  };

  const db = {
    auction: {
      findUnique: vi.fn(async (): Promise<unknown> => auction),
      updateMany: vi.fn(),
    },

    reauctionRound: {
      findMany: vi.fn(async (): Promise<unknown[]> => [round]),
      updateMany: vi.fn(),
    },

    reauctionAttempt: {
      findMany: vi.fn(async (): Promise<unknown[]> => [attempt]),
      updateMany: vi.fn(),
    },

    auctionPlayer: {
      count: vi.fn(async () => 0),
      findFirst: vi.fn(async (): Promise<unknown> => original),
      updateMany: vi.fn(),
    },

    auctionTeam: {
      findMany: vi.fn(async (): Promise<unknown[]> => teams),
      updateMany: vi.fn(),
    },

    bid: {
      findMany: vi.fn(async (): Promise<unknown[]> => [bid]),
      create: vi.fn(),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  return {
    auction,
    round,
    attempt,
    original,
    teams,
    bid,
    db,
    read: () => readLockedPausedFreshSquadReauction(
      tx,
      auctionId,
    ),
    tx,
  };
}

describe('paused reauction persisted recovery reader', () => {
  it('recovers frozen timer and accepted leading bid', async () => {
    const f = fixture();

    expect(await f.read()).toMatchObject({
      auctionId,
      roundId,
      attemptId,
      auctionPlayerId: playerId,
      status: 'PAUSED',
      phase: 'BIDDING',
      remainingMs: 15000,
      biddingEndsAt: null,
      leadingBidId: bidId,
      leadingTeamId: teamId,
      highestBid: '150.00',
      canAdvance: false,
    });
  });

  it('scopes every relevant database read', async () => {
    const f = fixture();

    await f.read();

    expect(f.db.auction.findUnique).toHaveBeenCalledWith({
      where: { id: auctionId },
    });

    expect(f.db.reauctionRound.findMany).toHaveBeenCalledWith({
      where: { auctionId, status: 'ACTIVE' },
      take: 2,
    });

    expect(f.db.reauctionAttempt.findMany).toHaveBeenCalledWith({
      where: { auctionId, status: 'LIVE' },
      take: 2,
    });

    expect(f.db.auctionPlayer.count).toHaveBeenCalledWith({
      where: { auctionId, status: 'LIVE' },
    });

    expect(f.db.auctionPlayer.findFirst).toHaveBeenCalledWith({
      where: { id: playerId, auctionId },
    });

    expect(f.db.auctionTeam.findMany).toHaveBeenCalledWith({
      where: { auctionId },
      orderBy: { id: 'asc' },
    });

    expect(f.db.bid.findMany).toHaveBeenCalledWith({
      where: { reauctionAttemptId: attemptId },
      orderBy: { id: 'asc' },
    });
  });

  it('never performs database writes', async () => {
    const f = fixture();

    await f.read();

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
    expect(f.db.reauctionRound.updateMany).not.toHaveBeenCalled();
    expect(f.db.reauctionAttempt.updateMany).not.toHaveBeenCalled();
    expect(f.db.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(f.db.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('recovers an attempt without bids', async () => {
    const f = fixture();

    f.db.bid.findMany.mockResolvedValueOnce([]);

    expect(await f.read()).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });
  });

  it('returns a frozen projection', async () => {
    expect(Object.isFrozen(
      await fixture().read(),
    )).toBe(true);
  });

  it('rejects malformed auction identifiers before reads', async () => {
    const f = fixture();

    await expect(
      readLockedPausedFreshSquadReauction(f.tx, 'invalid'),
    ).rejects.toThrow();

    expect(f.db.auction.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a missing auction', async () => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValueOnce(null);

    await expect(f.read()).rejects.toThrow();
  });

  it.each([
    ['foreign auction', { id: id(99) }],
    ['active auction', { status: 'ACTIVE' }],
    ['completed auction', { status: 'COMPLETED' }],
    ['retention format', { format: 'OFFICIAL_RETENTION' }],
    ['custom mode', { mode: 'CUSTOM' }],
    ['preparation phase', { phase: 'SET_PREPARATION' }],
    ['missing rulebook', { rulebookId: null }],
    ['missing dataset', { datasetId: null }],
    ['missing queue finalization', { queueFinalizedAt: null }],
    ['missing configuration lock', { configurationLockedAt: null }],
    ['missing pause time', { emergencyPausedAt: null }],
    ['invalid frozen duration', { emergencyPauseRemainingMs: 14999 }],
    ['final review overlap', { finalReviewStartedAt: new Date(19000) }],
    ['preparation overlap', { preparationEndsAt: new Date(35000) }],
  ])('rejects %s', async (_label, patch) => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValueOnce({
      ...f.auction,
      ...patch,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects missing active round', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValueOnce([]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate active rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValueOnce([
      f.round,
      { ...f.round, id: id(99) },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects foreign round references', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValueOnce([
      { ...f.round, auctionId: id(99) },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects concurrent original live players', async () => {
    const f = fixture();

    f.db.auctionPlayer.count.mockResolvedValueOnce(1);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects missing live attempts', async () => {
    const f = fixture();

    f.db.reauctionAttempt.findMany.mockResolvedValueOnce([]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate live attempts', async () => {
    const f = fixture();

    f.db.reauctionAttempt.findMany.mockResolvedValueOnce([
      f.attempt,
      { ...f.attempt, id: id(99) },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it.each([
    ['foreign round', { roundId: id(99) }],
    ['foreign auction', { auctionId: id(99) }],
    ['different player', { auctionPlayerId: id(99) }],
    ['settled attempt', { status: 'SOLD' }],
    ['changed deadline', { biddingEndsAt: new Date(35001) }],
    ['missing deadline', { biddingEndsAt: null }],
  ])('rejects attempt with %s', async (_label, patch) => {
    const f = fixture();

    f.db.reauctionAttempt.findMany.mockResolvedValueOnce([
      { ...f.attempt, ...patch },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects missing original player', async () => {
    const f = fixture();

    f.db.auctionPlayer.findFirst.mockResolvedValueOnce(null);

    await expect(f.read()).rejects.toThrow();
  });

  it.each([
    ['sold original player', { status: 'SOLD' }],
    ['foreign original player', { auctionId: id(99) }],
    ['assigned original player', { teamId }],
    ['changed original base price', { basePrice: money('101.00') }],
  ])('rejects %s', async (_label, patch) => {
    const f = fixture();

    f.db.auctionPlayer.findFirst.mockResolvedValueOnce({
      ...f.original,
      ...patch,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects foreign teams', async () => {
    const f = fixture();

    f.db.auctionTeam.findMany.mockResolvedValueOnce([
      f.teams[0],
      { ...f.teams[1], auctionId: id(99) },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it.each([
    ['foreign attempt', { reauctionAttemptId: id(99) }],
    ['foreign auction', { auctionId: id(99) }],
    ['original bid', { reauctionAttemptId: null }],
    ['foreign player', { auctionPlayerId: id(99) }],
    ['unknown team', { teamId: id(99) }],
    ['post-pause bid', { createdAt: new Date(20001) }],
  ])('rejects %s', async (_label, patch) => {
    const f = fixture();

    f.db.bid.findMany.mockResolvedValueOnce([
      { ...f.bid, ...patch },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate persisted bids', async () => {
    const f = fixture();

    f.db.bid.findMany.mockResolvedValueOnce([
      f.bid,
      f.bid,
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('propagates database failures without returning a projection', async () => {
    const f = fixture();

    f.db.bid.findMany.mockRejectedValueOnce(
      new Error('database unavailable'),
    );

    await expect(f.read()).rejects.toThrow(
      'database unavailable',
    );
  });
});

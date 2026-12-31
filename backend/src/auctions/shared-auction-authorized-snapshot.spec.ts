import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readAuthorizedFreshSquadSnapshot,
} from './shared-auction-authorized-snapshot.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

import {
  readLockedAuthorizedPausedFreshSquadReauction,
} from './fresh-squad-reauction-authorized-recovery.js';

vi.mock('./fresh-squad-reauction-authorized-recovery.js', () => ({
  readLockedAuthorizedPausedFreshSquadReauction: vi.fn(),
}));

const recoverReauction = vi.mocked(
  readLockedAuthorizedPausedFreshSquadReauction,
);

import {
  readLockedAuthorizedActiveFreshSquadReauction,
} from './fresh-squad-reauction-active-recovery.js';

vi.mock('./fresh-squad-reauction-active-recovery.js', () => ({
  readLockedAuthorizedActiveFreshSquadReauction: vi.fn(),
}));

const recoverActive = vi.mocked(
  readLockedAuthorizedActiveFreshSquadReauction,
);

const authorize = vi.mocked(authorizeAuctionTransaction);

const NOW = new Date('2026-12-30T09:00:00.000Z');

const AUCTION = '10000000-0000-4000-8000-000000000001';
const USER = '10000000-0000-4000-8000-000000000002';
const SESSION = '10000000-0000-4000-8000-000000000003';
const PLAYER = '10000000-0000-4000-8000-000000000004';
const TEAM = '10000000-0000-4000-8000-000000000005';

const expiresAt = NOW.getTime() + 3600000;

function fixture() {
  const authenticated = {
    identity: {
      userId: USER,
      sessionId: SESSION,
      expiresAt: Math.floor(expiresAt / 1000),
    },
  } as unknown as AuthenticatedSession;

  const actor: AuthorizedAuctionActor = {
    userId: USER,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: expiresAt,
    auctionId: AUCTION,
    permission: 'WATCH',
    teamId: null,
  };

  const auction = {
    id: AUCTION,
    name: 'IPL Fresh Squad Auction',
    status: 'ACTIVE',
    phase: 'BIDDING',
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    queueMode: 'ALL_PLAYERS',
    currentSetNumber: null as number | null,
    preparationEndsAt: null as Date | null,
    configurationLockedAt: NOW,
    queueFinalizedAt: NOW,
    rulebookId: 'rulebook-1',
    datasetId: 'dataset-1',
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null as string | null,
    emergencyPausePlayerId: null as string | null,
  };

  const team = {
    id: TEAM,
    auctionId: AUCTION,
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    totalPurse: '1200000000.00',
    remainingPurse: '1000000000.00',
  };

  const player = {
    id: PLAYER,
    auctionId: AUCTION,
    playerId: 'official-player-1',
    teamId: null,
    status: 'LIVE',
    queueOrder: 1,
    setNumber: null,
    basePrice: '20000000.00',
    soldPrice: null,
    biddingStartedAt: new Date(NOW.getTime() - 10000),
    biddingEndsAt: new Date(NOW.getTime() + 18432),
    completedAt: null,
    bids: [{
      id: 'bid-1',
      amount: '22000000.00',
      teamId: TEAM,
      createdAt: NOW,
      team: {
        id: TEAM,
        teamCode: team.teamCode,
        teamName: team.teamName,
        remainingPurse: team.remainingPurse,
      },
    }],
  };

  const db = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([player]),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue([team]),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  const transaction = vi.fn(
    async (
      callback: (client: Prisma.TransactionClient) =>
        Promise<unknown>,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  authorize.mockResolvedValue(actor);

  const read = () => readAuthorizedFreshSquadSnapshot(
    prisma,
    authenticated,
    AUCTION,
  );

  function pauseBidding() {
    const pausedAt = new Date(NOW.getTime() - 60000);

    db.auction.findUnique.mockResolvedValue({
      ...auction,
      status: 'PAUSED',
      emergencyPausedAt: pausedAt,
      emergencyPauseRemainingMs: 18432,
      emergencyPausePhase: 'BIDDING',
      emergencyPausePlayerId: PLAYER,
    });

    db.auctionPlayer.findMany.mockResolvedValue([{
      ...player,
      biddingStartedAt: new Date(
        pausedAt.getTime() - 10000,
      ),
      biddingEndsAt: new Date(
        pausedAt.getTime() + 18432,
      ),
    }]);
  }

  return {
    authenticated,
    actor,
    auction,
    team,
    player,
    db,
    tx,
    transaction,
    read,
    pauseBidding,
  };
}

describe('Authorized Fresh Squad recovery snapshot', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses existing WATCH authorization', async () => {
    const f = fixture();

    await f.read();

    expect(authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      {
        auctionId: AUCTION,
        permission: 'WATCH',
      },
    );
  });

  it('uses a serializable transaction', async () => {
    const f = fixture();

    await f.read();

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('returns an active auction snapshot', async () => {
    const f = fixture();
    const result = await f.read();

    expect(result.payload.auction.status).toBe('ACTIVE');
    expect(result.payload.emergencyPause).toBeNull();
    expect(result.payload.biddingEndsAt)
      .toEqual(f.player.biddingEndsAt);
    expect(result.sessionExpiresAt).toBe(expiresAt);
  });

  it('recovers exact frozen bidding milliseconds', async () => {
    const f = fixture();
    f.pauseBidding();

    const result = await f.read();

    expect(result.payload.auction.status).toBe('PAUSED');
    expect(result.payload.emergencyPause?.remainingMs)
      .toBe(18432);
    expect(result.payload.biddingEndsAt).toBeNull();
    expect(result.payload.currentPlayer?.biddingEndsAt)
      .toBeNull();
    expect(result.payload.players[0].biddingEndsAt)
      .toBeNull();
  });

  it('preserves accepted bids and team purses', async () => {
    const f = fixture();
    f.pauseBidding();

    const result = await f.read();

    expect(result.payload.currentPlayer?.bids)
      .toEqual(f.player.bids);
    expect(result.payload.teams).toEqual([f.team]);
  });

  it('recovers a paused preparation timer', async () => {
    const f = fixture();
    const pausedAt = new Date(NOW.getTime() - 120000);

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      status: 'PAUSED',
      phase: 'SET_PREPARATION',
      queueMode: 'SET_WISE',
      currentSetNumber: 2,
      preparationEndsAt: new Date(
        pausedAt.getTime() + 45678,
      ),
      emergencyPausedAt: pausedAt,
      emergencyPauseRemainingMs: 45678,
      emergencyPausePhase: 'SET_PREPARATION',
    });

    f.db.auctionPlayer.findMany.mockResolvedValue([]);

    const result = await f.read();

    expect(result.payload.emergencyPause?.remainingMs)
      .toBe(45678);
    expect(result.payload.auction.preparationEndsAt)
      .toBeNull();
    expect(result.payload.currentPlayer).toBeNull();
  });

  it('recovers the same pause after elapsed time', async () => {
    const f = fixture();
    f.pauseBidding();

    const first = await f.read();

    vi.setSystemTime(
      new Date(NOW.getTime() + 600000),
    );

    const second = await f.read();

    expect(second.payload).toEqual(first.payload);
  });

  it('rejects unauthorized access before reading data', async () => {
    const f = fixture();

    authorize.mockRejectedValue(
      new Error('Auction permission denied.'),
    );

    await expect(f.read()).rejects.toThrow(
      'Auction permission denied.',
    );

    expect(f.db.auction.findUnique)
      .not.toHaveBeenCalled();
    expect(f.db.auctionPlayer.findMany)
      .not.toHaveBeenCalled();
    expect(f.db.auctionTeam.findMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    { permission: 'CONTROL' },
    { userId: 'different-user' },
    { sessionId: 'different-session' },
    { sessionExpiresAt: NOW.getTime() },
    { sessionExpiresAt: NaN },
  ])('rejects invalid authority %j', async state => {
    const f = fixture();

    authorize.mockResolvedValue({
      ...f.actor,
      ...state,
    } as AuthorizedAuctionActor);

    await expect(f.read()).rejects.toThrow(
      'Auction snapshot authority expired.',
    );

    expect(f.db.auction.findUnique)
      .not.toHaveBeenCalled();
  });

  it('rejects expired token authority', async () => {
    const f = fixture();

    vi.setSystemTime(new Date(expiresAt));

    await expect(f.read()).rejects.toThrow(
      'Auction snapshot authority expired.',
    );
  });

  it('rechecks session expiry before returning data', async () => {
    const f = fixture();

    f.db.auctionTeam.findMany.mockImplementation(
      async () => {
        vi.setSystemTime(new Date(expiresAt));
        return [f.team];
      },
    );

    await expect(f.read()).rejects.toThrow(
      'Auction snapshot authority expired.',
    );
  });

  it('rejects a missing auction', async () => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue(null);

    await expect(f.read()).rejects.toThrow(
      'Auction unavailable.',
    );
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { configurationLockedAt: null },
    { queueFinalizedAt: null },
    { rulebookId: null },
    { datasetId: null },
    { status: 'DRAFT' },
    { status: 'COMPLETED' },
    { phase: 'FINISHED' },
  ])('rejects unsupported auction state %j', async state => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      ...state,
    });

    await expect(f.read()).rejects.toThrow(
      'Unsupported formatted auction recovery state.',
    );

    expect(f.db.auctionPlayer.findMany)
      .not.toHaveBeenCalled();
  });

  it('rejects formatted pause without persisted metadata', async () => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      status: 'PAUSED',
    });

    await expect(f.read()).rejects.toThrow(
      'Missing formatted emergency pause state.',
    );
  });

  it('rejects corrupted persisted pause duration', async () => {
    const f = fixture();
    f.pauseBidding();

    const state = await f.db.auction.findUnique();

    f.db.auction.findUnique.mockResolvedValue({
      ...state,
      emergencyPauseRemainingMs: 1,
    });

    await expect(f.read()).rejects.toThrow(
      'Invalid persisted emergency pause recovery state.',
    );
  });

  it('rejects a cross-auction player', async () => {
    const f = fixture();

    f.db.auctionPlayer.findMany.mockResolvedValue([{
      ...f.player,
      auctionId: 'another-auction',
    }]);

    await expect(f.read()).rejects.toThrow(
      'Invalid auction player snapshot.',
    );
  });

  it('rejects a cross-auction team', async () => {
    const f = fixture();

    f.db.auctionTeam.findMany.mockResolvedValue([{
      ...f.team,
      auctionId: 'another-auction',
    }]);

    await expect(f.read()).rejects.toThrow(
      'Invalid auction team snapshot.',
    );
  });

  it('rejects missing live player during bidding', async () => {
    const f = fixture();

    f.db.auctionPlayer.findMany.mockResolvedValue([]);

    await expect(f.read()).rejects.toThrow(
      'Invalid formatted live player state.',
    );

    expect(recoverActive).not.toHaveBeenCalled();
    expect(recoverReauction).not.toHaveBeenCalled();
  });

  it('rejects multiple live players during bidding', async () => {
    const f = fixture();

    f.db.auctionPlayer.findMany.mockResolvedValue([
      f.player,
      { ...f.player, id: 'another-player' },
    ]);

    await expect(f.read()).rejects.toThrow(
      'Invalid formatted live player state.',
    );
  });

  it('rejects a live player during preparation', async () => {
    const f = fixture();

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      phase: 'SET_PREPARATION',
    });

    await expect(f.read()).rejects.toThrow(
      'Invalid formatted live player state.',
    );
  });

  it('selects only the highest valid bid', async () => {
    const f = fixture();

    await f.read();

    expect(f.db.auctionPlayer.findMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        select: expect.objectContaining({
          bids: expect.objectContaining({
            where: { status: 'VALID', reauctionAttemptId: null },
            take: 1,
            orderBy: [
              { amount: 'desc' },
              { createdAt: 'asc' },
              { id: 'asc' },
            ],
          }),
        }),
      }));
  });

  it('does not expose internal auction metadata', async () => {
    const f = fixture();

    const result = await f.read();

    for (const field of [
      'hostUserId',
      'rulebookId',
      'datasetId',
      'configurationLockedAt',
      'queueFinalizedAt',
      'emergencyPausedAt',
      'emergencyPauseRemainingMs',
      'emergencyPausePlayerId',
    ]) {
      expect(result.payload.auction)
        .not.toHaveProperty(field);
    }
  });
});


describe('Shared paused reauction snapshot routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function reauctionFixture() {
    const f = fixture();
    const pausedAt = new Date(NOW.getTime() - 60000);

    const original = {
      ...f.player,
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
      completedAt: new Date(pausedAt.getTime() - 60000),
      bids: [],
    };

    f.db.auction.findUnique.mockResolvedValue({
      ...f.auction,
      status: 'PAUSED',
      emergencyPausedAt: pausedAt,
      emergencyPauseRemainingMs: 18432,
      emergencyPausePhase: 'BIDDING',
      emergencyPausePlayerId: PLAYER,
    });

    f.db.auctionPlayer.findMany.mockResolvedValue([original]);

    const recovered = {
      auctionId: AUCTION,
      roundId: '10000000-0000-4000-8000-000000000006',
      attemptId: '10000000-0000-4000-8000-000000000007',
      auctionPlayerId: PLAYER,
      status: 'PAUSED' as const,
      phase: 'BIDDING' as const,
      emergencyPausedAt: pausedAt.toISOString(),
      remainingMs: 18432,
      biddingEndsAt: null,
      preparationEndsAt: null,
      leadingBidId: '10000000-0000-4000-8000-000000000008',
      leadingTeamId: TEAM,
      highestBid: '22000000.00',
      validBidCount: 1,
      canAdvance: false as const,
    };

    f.db.reauctionRound.findMany.mockResolvedValue([{
      id: recovered.roundId,
      auctionId: AUCTION,
      status: 'ACTIVE',
    }]);
    recoverReauction.mockResolvedValue(recovered);

    return { ...f, original, recovered };
  }

  it('uses the same WATCH-authorized transaction', async () => {
    const f = reauctionFixture();

    await f.read();

    expect(recoverReauction).toHaveBeenCalledWith(
      f.tx, f.authenticated, f.actor, AUCTION,
    );

    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledTimes(1);
  });

  it('preserves original UNSOLD records', async () => {
    const f = reauctionFixture();
    const result = await f.read();

    expect(result.payload.players).toEqual([f.original]);
    expect(result.payload.currentPlayer).toBeNull();
    expect(result.payload.reauction).toEqual(f.recovered);
  });

  it('returns the exact frozen timer', async () => {
    const f = reauctionFixture();
    const result = await f.read();

    expect(result.payload.biddingEndsAt).toBeNull();
    expect(result.payload.emergencyPause?.remainingMs).toBe(18432);
    expect(result.payload.auction.preparationEndsAt).toBeNull();
  });

  it('preserves verified leading bid and team', async () => {
    const f = reauctionFixture();
    const result = await f.read();

    expect(result.payload.reauction?.highestBid)
      .toBe('22000000.00');

    expect(result.payload.reauction?.leadingTeamId).toBe(TEAM);

    expect(() => JSON.stringify(result.payload)).not.toThrow();
  });

  it('does not route an original paused live player to reauction', async () => {
    const f = fixture();
    f.pauseBidding();

    await f.read();

    expect(recoverReauction).not.toHaveBeenCalled();
  });

  it('does not route an original active auction to reauction', async () => {
    const f = fixture();

    await f.read();

    expect(recoverReauction).not.toHaveBeenCalled();
  });

  it('excludes reauction bids from original player history', async () => {
    const f = fixture();

    await f.read();

    expect(f.db.auctionPlayer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          bids: expect.objectContaining({
            where: {
              status: 'VALID',
              reauctionAttemptId: null,
            },
          }),
        }),
      }),
    );
  });

  it('rejects recovery timer mismatch', async () => {
    const f = reauctionFixture();

    recoverReauction.mockResolvedValue({
      ...f.recovered,
      remainingMs: 18431,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects recovery player mismatch', async () => {
    const f = reauctionFixture();

    recoverReauction.mockResolvedValue({
      ...f.recovered,
      auctionPlayerId: TEAM,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects recovery parent mismatch', async () => {
    const f = reauctionFixture();

    recoverReauction.mockResolvedValue({
      ...f.recovered,
      auctionId: TEAM,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects recovery failure without falling back', async () => {
    const f = reauctionFixture();

    recoverReauction.mockRejectedValue(
      new Error('Recovery integrity failure'),
    );

    await expect(f.read()).rejects.toThrow(
      'Recovery integrity failure',
    );
  });

  it('rejects expired authority after recovery', async () => {
    const f = reauctionFixture();

    recoverReauction.mockImplementation(async () => {
      vi.setSystemTime(new Date(expiresAt + 1));
      return f.recovered;
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects mismatched WATCH auction identity', async () => {
    const f = reauctionFixture();

    authorize.mockResolvedValue({
      ...f.actor,
      auctionId: TEAM,
    });

    await expect(f.read()).rejects.toThrow();

    expect(recoverReauction).not.toHaveBeenCalled();
  });
});


describe('Shared active reauction snapshot routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function activeFixture() {
    const f = fixture();

    const original = {
      ...f.player,
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
      completedAt: new Date(NOW.getTime() - 60000),
      bids: [],
    };

    f.db.auctionPlayer.findMany.mockResolvedValue([original]);

    const deadline = new Date(NOW.getTime() + 18000);

    const recovered = {
      auctionId: AUCTION,
      roundId: '10000000-0000-4000-8000-000000000006',
      attemptId: '10000000-0000-4000-8000-000000000007',
      auctionPlayerId: PLAYER,
      status: 'ACTIVE' as const,
      phase: 'BIDDING' as const,
      emergencyPausedAt: null,
      remainingMs: 18000,
      biddingEndsAt: deadline.toISOString(),
      preparationEndsAt: null,
      leadingBidId: '10000000-0000-4000-8000-000000000008',
      leadingTeamId: TEAM,
      highestBid: '22000000.00',
      validBidCount: 1,
      expired: false,
      canAdvance: false as const,
    };

    f.db.reauctionRound.findMany.mockResolvedValue([{
      id: recovered.roundId,
      auctionId: AUCTION,
      status: 'ACTIVE',
    }]);
    recoverActive.mockResolvedValue(recovered);

    return { ...f, original, recovered, deadline };
  }

  it('uses the same WATCH-authorized transaction', async () => {
    const f = activeFixture();

    await f.read();

    expect(recoverActive).toHaveBeenCalledWith(
      f.tx, f.authenticated, f.actor, AUCTION,
    );

    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(recoverReauction).not.toHaveBeenCalled();
  });

  it('preserves the original UNSOLD record', async () => {
    const f = activeFixture();
    const result = await f.read();

    expect(result.payload.players).toEqual([f.original]);
    expect(result.payload.currentPlayer).toBeNull();
    expect(result.payload.reauction).toEqual(f.recovered);
  });

  it('returns the persisted active deadline', async () => {
    const f = activeFixture();
    const result = await f.read();

    expect(result.payload.biddingEndsAt).toEqual(f.deadline);
    expect(result.payload.emergencyPause).toBeNull();
  });

  it('projects the current attempt separately', async () => {
    const f = activeFixture();
    const result = await f.read();

    expect(result.payload.reauctionCurrentPlayer).toMatchObject({
      id: PLAYER,
      status: 'LIVE',
      reauctionAttemptId: f.recovered.attemptId,
      biddingEndsAt: f.deadline,
      leadingTeamId: TEAM,
      highestBid: '22000000.00',
      completedAt: null,
      bids: [],
    });

    expect(result.payload.players[0].status).toBe('UNSOLD');
    expect(() => JSON.stringify(result.payload)).not.toThrow();
  });

  it('supports active attempts without bids', async () => {
    const f = activeFixture();

    recoverActive.mockResolvedValue({
      ...f.recovered,
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });

    const result = await f.read();

    expect(result.payload.reauctionCurrentPlayer).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
    });
  });

  it('returns expired deadlines without progressing', async () => {
    const f = activeFixture();
    const expired = new Date(NOW.getTime() - 1000);

    recoverActive.mockResolvedValue({
      ...f.recovered,
      biddingEndsAt: expired.toISOString(),
      remainingMs: 0,
      expired: true,
    });

    const result = await f.read();

    expect(result.payload.biddingEndsAt).toEqual(expired);
    expect(result.payload.reauction).toMatchObject({
      expired: true,
      canAdvance: false,
    });
  });

  it('does not route an ordinary live auction to reauction', async () => {
    const f = fixture();

    await f.read();

    expect(recoverActive).not.toHaveBeenCalled();
  });

  it('does not route an ordinary paused auction to active recovery', async () => {
    const f = fixture();
    f.pauseBidding();

    await f.read();

    expect(recoverActive).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: TEAM },
    { auctionPlayerId: TEAM },
    { biddingEndsAt: 'invalid' },
    { biddingEndsAt: new Date(NOW.getTime() + 30001).toISOString() },
    { remainingMs: -1 },
    { remainingMs: 30001 },
    { remainingMs: 1.5 },
  ])('rejects inconsistent active recovery %j', async patch => {
    const f = activeFixture();

    recoverActive.mockResolvedValue({
      ...f.recovered,
      ...patch,
    });

    await expect(f.read()).rejects.toThrow();
  });

  it('fails closed when active recovery rejects', async () => {
    const f = activeFixture();

    recoverActive.mockRejectedValue(
      new Error('Active recovery integrity failure'),
    );

    await expect(f.read()).rejects.toThrow(
      'Active recovery integrity failure',
    );
  });

  it('rechecks authority after active recovery', async () => {
    const f = activeFixture();

    recoverActive.mockImplementation(async () => {
      vi.setSystemTime(new Date(expiresAt + 1));
      return f.recovered;
    });

    await expect(f.read()).rejects.toThrow();
  });
});


describe('Contradictory reauction recovery state', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const round = {
    id: '10000000-0000-4000-8000-000000000006',
    auctionId: AUCTION,
    status: 'ACTIVE',
  };

  it('rejects simultaneous original and reauction live state', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([round]);

    await expect(f.read()).rejects.toThrow(
      'Conflicting original and reauction live state.',
    );

    expect(recoverActive).not.toHaveBeenCalled();
    expect(recoverReauction).not.toHaveBeenCalled();
  });

  it('rejects contradictory paused live state', async () => {
    const f = fixture();

    f.pauseBidding();

    f.db.reauctionRound.findMany.mockResolvedValue([round]);

    await expect(f.read()).rejects.toThrow(
      'Conflicting original and reauction live state.',
    );
  });

  it('rejects multiple active reauction rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      round,
      {
        ...round,
        id: '10000000-0000-4000-8000-000000000009',
      },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a cross-auction active round', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { ...round, auctionId: TEAM },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects malformed active round identity', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { ...round, id: 'invalid' },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a non-active round returned by the active query', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { ...round, status: 'COMPLETED' },
    ]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects active reauction during set preparation', async () => {
    const f = fixture();

    Object.assign(f.auction, {
      phase: 'SET_PREPARATION',
      preparationEndsAt: new Date(NOW.getTime() + 30000),
    });

    f.db.auctionPlayer.findMany.mockResolvedValue([]);

    f.db.reauctionRound.findMany.mockResolvedValue([round]);

    await expect(f.read()).rejects.toThrow(
      'Conflicting original and reauction live state.',
    );
  });

  it('rejects missing active round before invoking recovery', async () => {
    const f = fixture();

    f.db.auctionPlayer.findMany.mockResolvedValue([
      {
        ...f.player,
        status: 'UNSOLD',
        teamId: null,
        soldPrice: null,
        bids: [],
      },
    ]);

    await expect(f.read()).rejects.toThrow(
      'Invalid formatted live player state.',
    );

    expect(recoverActive).not.toHaveBeenCalled();
  });
});

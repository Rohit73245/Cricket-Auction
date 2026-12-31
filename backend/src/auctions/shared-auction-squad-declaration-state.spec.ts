import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  readOfficialFreshSquadDeclarationState,
  readOfficialFreshSquadPostSettlementState,
} from './shared-auction-squad-declaration-state.js';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundLiveFreshSquadSnapshots: vi.fn(),
}));

const auctionId = 'auction-1';
const teamId = 'team-1';

function decimal(value: string) {
  return new Prisma.Decimal(value);
}

function fixture() {
  const snapshot = {
    auction: {
      phase: 'BIDDING',
    },
    rulebook: {
      currency: 'INR',
      teamPurse: '10000.00',
      minimumSquadSize: 2,
      maximumSquadSize: 5,
      maximumOverseasPlayers: 2 as number | null,
      minimumLocalPlayers: null as number | null,
      minimumUnder22Players: null as number | null,
      bidIncrements: {
        mode: 'FIXED_EXACT',
        tiers: [{ below: 200, increment: 10 }],
        aboveLastTier: {
          mode: 'FIXED',
          increment: 20,
        },
      },
    },
    teams: [
      { teamCode: 'TEAM1' },
      { teamCode: 'TEAM2' },
    ],
    players: [
      {
        playerId: 'player-1',
        basePrice: '100.00',
        isOverseas: false as boolean | null,
      },
      {
        playerId: 'player-2',
        basePrice: '100.00',
        isOverseas: true as boolean | null,
      },
      {
        playerId: 'player-3',
        basePrice: '100.00',
        isOverseas: false as boolean | null,
      },
    ],
  };

  const auction = {
    id: auctionId,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    queueMode: 'ALL_PLAYERS',
    preparationEndsAt: null as Date | null,
    configurationLockedAt: new Date() as Date | null,
    queueFinalizedAt: new Date() as Date | null,
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null as string | null,
    emergencyPausePlayerId: null as string | null,
  };

  const team = {
    id: teamId,
    auctionId,
    ownerUserId: 'owner-1' as string | null,
    teamCode: 'TEAM1',
    totalPurse: decimal('10000.00'),
    remainingPurse: decimal('9700.00'),
    retentionDeduction: decimal('0.00'),
    squadCompletedAt: null as Date | null,
    squadCompletionSource: null as string | null,
  };

  const otherTeam = {
    ...team,
    id: 'team-2',
    ownerUserId: 'owner-2',
    teamCode: 'TEAM2',
    remainingPurse: decimal('10000.00'),
  };

  const sold1 = {
    id: 'sold-1',
    auctionId,
    playerId: 'player-1',
    status: 'SOLD',
    teamId: teamId as string | null,
    soldPrice: decimal('150.00') as Prisma.Decimal | null,
    basePrice: decimal('100.00'),
    completedAt: new Date() as Date | null,
    biddingEndsAt: null as Date | null,
  };

  const sold2 = {
    ...sold1,
    id: 'sold-2',
    playerId: 'player-2',
  };

  const live: typeof sold1 = {
    ...sold1,
    id: 'live-1',
    playerId: 'player-3',
    status: 'LIVE',
    teamId: null,
    soldPrice: null,
    completedAt: null,
    biddingEndsAt: new Date(Date.now() + 30000),
  };

  const players = [sold1, sold2, live];

  const allocations = players.map(row => ({
    auctionId,
    playerId: row.playerId,
    allocationType: 'AUCTION_POOL',
  }));

  const db = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    auctionTeam: {
      findFirst: vi.fn().mockImplementation(
        async ({ where }) => {
          if (where.id === teamId) return team;
          if (where.id === otherTeam.id) return otherTeam;
          return null;
        },
      ),
      updateMany: vi.fn(),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(players),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue(allocations),
    },
    auctionRetainedPlayer: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    bid: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };

  vi.mocked(loadBoundLiveFreshSquadSnapshots)
    .mockResolvedValue(
      snapshot as unknown as Awaited<
        ReturnType<typeof loadBoundLiveFreshSquadSnapshots>
      >,
    );

  const tx = db as unknown as Prisma.TransactionClient;

  return {
    snapshot,
    auction,
    team,
    otherTeam,
    sold1,
    sold2,
    live,
    players,
    allocations,
    db,
    tx,
  };
}

type Fixture = ReturnType<typeof fixture>;

function read(f: Fixture) {
  return readOfficialFreshSquadDeclarationState(
    f.tx,
    auctionId,
    teamId,
  );
}

function leadingBid(f: Fixture, leadingTeamId: string) {
  return {
    auctionId,
    auctionPlayerId: f.live.id,
    teamId: leadingTeamId,
    amount: decimal('100.00'),
    status: 'VALID',
  };
}

describe('Trusted Official Fresh Squad declaration state', () => {
  beforeEach(() => vi.resetAllMocks());

  it('derives trusted squad size, purse and composition', async () => {
    const f = fixture();

    const state = await read(f);

    expect(state).toMatchObject({
      auctionId,
      teamId,
      ownerUserId: 'owner-1',
      phase: 'BIDDING',
      squadSize: 2,
      overseasCount: 1,
      remainingPurse: 970000n,
      minimumSquadSize: 2,
      maximumSquadSize: 5,
      mandatoryCompositionSatisfied: true,
      hasOutstandingLeadingBid: false,
      hasOutstandingRtmObligation: false,
    });

    expect(Object.isFrozen(state)).toBe(true);
    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('reports an unresolved leading bid for the owner', async () => {
    const f = fixture();

    f.db.bid.findFirst.mockResolvedValue(
      leadingBid(f, teamId),
    );

    expect(await read(f)).toMatchObject({
      hasOutstandingLeadingBid: true,
    });
  });

  it('does not treat another team leading as an owner obligation', async () => {
    const f = fixture();

    f.db.bid.findFirst.mockResolvedValue(
      leadingBid(f, 'team-2'),
    );

    expect(await read(f)).toMatchObject({
      hasOutstandingLeadingBid: false,
    });
  });

  it('preserves unresolved bids after timer expiry', async () => {
    const f = fixture();

    f.live.biddingEndsAt = new Date(Date.now() - 1000);

    f.db.bid.findFirst.mockResolvedValue(
      leadingBid(f, teamId),
    );

    expect(await read(f)).toMatchObject({
      hasOutstandingLeadingBid: true,
    });
  });

  it('uses deterministic accepted-bid ordering', async () => {
    const f = fixture();

    await read(f);

    expect(f.db.bid.findFirst).toHaveBeenCalledWith({
      where: {
        auctionId,
        auctionPlayerId: f.live.id,
        status: 'VALID',
      },
      orderBy: [
        { amount: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });
  });

  it('supports valid set preparation without a live player', async () => {
    const f = fixture();

    f.auction.phase = 'SET_PREPARATION';
    f.auction.queueMode = 'SET_WISE';
    f.auction.preparationEndsAt =
      new Date(Date.now() + 60000);

    f.live.status = 'QUEUED';

    expect(await read(f)).toMatchObject({
      phase: 'SET_PREPARATION',
      hasOutstandingLeadingBid: false,
    });

    expect(f.db.bid.findFirst).not.toHaveBeenCalled();
  });

  it('reports a violated overseas composition limit', async () => {
    const f = fixture();

    f.snapshot.rulebook.maximumOverseasPlayers = 0;

    expect(await read(f)).toMatchObject({
      mandatoryCompositionSatisfied: false,
    });
  });

  it('supports rules without an overseas maximum', async () => {
    const f = fixture();

    f.snapshot.rulebook.maximumOverseasPlayers = null;
    f.snapshot.players[1].isOverseas = null;

    expect(await read(f)).toMatchObject({
      mandatoryCompositionSatisfied: true,
    });
  });

  it('fails closed when verified snapshot loading fails', async () => {
    const f = fixture();

    vi.mocked(loadBoundLiveFreshSquadSnapshots)
      .mockRejectedValue(new Error('Snapshot verification failed'));

    await expect(read(f))
      .rejects.toThrow('Snapshot verification failed');

    expect(f.db.auction.findUnique)
      .not.toHaveBeenCalled();
  });

  const invalidCases: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'unsupported auction format',
      change: f => {
        f.auction.format = 'OFFICIAL_RETENTION';
      },
    },
    {
      name: 'unsupported auction mode',
      change: f => {
        f.auction.mode = 'CUSTOM';
      },
    },
    {
      name: 'unlocked configuration',
      change: f => {
        f.auction.configurationLockedAt = null;
      },
    },
    {
      name: 'unfinalized queue',
      change: f => {
        f.auction.queueFinalizedAt = null;
      },
    },
    {
      name: 'paused auction',
      change: f => {
        f.auction.status = 'PAUSED';
      },
    },
    {
      name: 'inconsistent emergency pause metadata',
      change: f => {
        f.auction.emergencyPauseRemainingMs = 1000;
      },
    },
    {
      name: 'unsupported local-player requirement',
      change: f => {
        f.snapshot.rulebook.minimumLocalPlayers = 1;
      },
    },
    {
      name: 'unsupported under-22 requirement',
      change: f => {
        f.snapshot.rulebook.minimumUnder22Players = 1;
      },
    },
    {
      name: 'ownerless team',
      change: f => {
        f.team.ownerUserId = null;
      },
    },
    {
      name: 'unknown official team',
      change: f => {
        f.team.teamCode = 'UNKNOWN';
      },
    },
    {
      name: 'completed squad',
      change: f => {
        f.team.squadCompletedAt = new Date();
        f.team.squadCompletionSource = 'DECLARE';
      },
    },
    {
      name: 'invalid completion metadata',
      change: f => {
        f.team.squadCompletedAt = new Date();
      },
    },
    {
      name: 'incorrect total purse',
      change: f => {
        f.team.totalPurse = decimal('9999.00');
      },
    },
    {
      name: 'incorrect remaining purse',
      change: f => {
        f.team.remainingPurse = decimal('9800.00');
      },
    },
    {
      name: 'unexpected retained players',
      change: f => {
        f.db.auctionRetainedPlayer.findMany
          .mockResolvedValue([{ id: 'retained-1' }]);
      },
    },
    {
      name: 'duplicate allocation',
      change: f => {
        f.allocations.push({ ...f.allocations[0] });
      },
    },
    {
      name: 'incomplete inventory',
      change: f => {
        f.players.pop();
      },
    },
    {
      name: 'unverified player price',
      change: f => {
        f.sold1.basePrice = decimal('99.00');
      },
    },
    {
      name: 'unknown purchased player eligibility',
      change: f => {
        f.snapshot.players[1].isOverseas = null;
      },
    },
    {
      name: 'invalid leading team',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue(
          leadingBid(f, 'unknown-team'),
        );
      },
    },
    {
      name: 'missing live bidding deadline',
      change: f => {
        f.live.biddingEndsAt = new Date(NaN);
      },
    },
  ];

  it.each(invalidCases)(
    'rejects $name without writing completion',
    async ({ change }) => {
      const f = fixture();

      change(f);

      await expect(read(f)).rejects.toThrow();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );
});


describe('Trusted post-settlement squad state', () => {
  beforeEach(() => vi.resetAllMocks());

  function settledFixture() {
    const f = fixture();

    f.live.status = 'SOLD';
    f.live.teamId = teamId;
    f.live.soldPrice = decimal('100.00');
    f.live.biddingEndsAt = new Date(Date.now() - 2000);
    f.live.completedAt = new Date(Date.now() - 1000);

    f.team.remainingPurse = decimal('9600.00');

    f.db.bid.findFirst.mockResolvedValue(
      leadingBid(f, teamId),
    );

    return f;
  }

  function readSettled(
    f: Fixture,
    playerId = f.live.id,
  ) {
    return readOfficialFreshSquadPostSettlementState(
      f.tx,
      auctionId,
      teamId,
      playerId,
    );
  }

  it('counts the newly purchased player and reconciles purse', async () => {
    const f = settledFixture();

    expect(await readSettled(f)).toMatchObject({
      auctionId,
      teamId,
      phase: 'BIDDING',
      squadSize: 3,
      overseasCount: 1,
      remainingPurse: 960000n,
      mandatoryCompositionSatisfied: true,
      hasOutstandingLeadingBid: false,
      hasOutstandingRtmObligation: false,
    });

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('reads the accepted winning bid deterministically', async () => {
    const f = settledFixture();

    await readSettled(f);

    expect(f.db.bid.findFirst).toHaveBeenCalledWith({
      where: {
        auctionId,
        auctionPlayerId: f.live.id,
        status: 'VALID',
      },
      orderBy: [
        { amount: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });
  });

  it('preserves the normal declaration live-player requirement', async () => {
    const f = settledFixture();

    await expect(read(f)).rejects.toThrow(
      'invalid live player state',
    );
  });

  it('rejects an empty settled player identifier', async () => {
    const f = settledFixture();

    await expect(readSettled(f, '')).rejects.toThrow(
      'invalid settled player identifier',
    );
  });

  it('rejects an unknown settled player identifier', async () => {
    const f = settledFixture();

    await expect(readSettled(f, 'unknown-player'))
      .rejects.toThrow();
  });

  const invalidCases: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'another live player',
      change: f => {
        f.sold1.status = 'LIVE';
        f.sold1.teamId = null;
        f.sold1.soldPrice = null;
        f.team.remainingPurse = decimal('9750.00');
      },
    },
    {
      name: 'incorrect phase',
      change: f => {
        f.auction.phase = 'SET_PREPARATION';
      },
    },
    {
      name: 'paused auction',
      change: f => {
        f.auction.status = 'PAUSED';
      },
    },
    {
      name: 'wrong purchasing team',
      change: f => {
        f.live.teamId = 'team-2';
        f.team.remainingPurse = decimal('9700.00');
      },
    },
    {
      name: 'missing sold price',
      change: f => {
        f.live.soldPrice = null;
      },
    },
    {
      name: 'missing completion timestamp',
      change: f => {
        f.live.completedAt = null;
      },
    },
    {
      name: 'missing bidding deadline',
      change: f => {
        f.live.biddingEndsAt = null;
      },
    },
    {
      name: 'settlement before bidding deadline',
      change: f => {
        f.live.completedAt = new Date(Date.now() - 3000);
      },
    },
    {
      name: 'future settlement timestamp',
      change: f => {
        f.live.completedAt = new Date(Date.now() + 60000);
      },
    },
    {
      name: 'missing winning bid',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue(null);
      },
    },
    {
      name: 'winning bid from another auction',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue({
          ...leadingBid(f, teamId),
          auctionId: 'another-auction',
        });
      },
    },
    {
      name: 'winning bid for another player',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue({
          ...leadingBid(f, teamId),
          auctionPlayerId: 'another-player',
        });
      },
    },
    {
      name: 'winning bid from another team',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue(
          leadingBid(f, 'team-2'),
        );
      },
    },
    {
      name: 'invalid winning bid status',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue({
          ...leadingBid(f, teamId),
          status: 'INVALID',
        });
      },
    },
    {
      name: 'winning amount different from sale price',
      change: f => {
        f.db.bid.findFirst.mockResolvedValue({
          ...leadingBid(f, teamId),
          amount: decimal('100.01'),
        });
      },
    },
    {
      name: 'unreconciled post-settlement purse',
      change: f => {
        f.team.remainingPurse = decimal('9700.00');
      },
    },
  ];

  it.each(invalidCases)(
    'rejects $name without completion writes',
    async ({ change }) => {
      const f = settledFixture();

      change(f);

      await expect(readSettled(f)).rejects.toThrow();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  validateOfficialFreshSquadBidTransaction,
  validateOfficialFreshSquadSettlementTransaction,
  validateOfficialFreshSquadUnsoldTransaction,
} from './shared-auction-transactional-bid.js';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundLiveFreshSquadSnapshots: vi.fn(),
}));

const input = {
  auctionId: 'auction-1',
  auctionPlayerId: 'live-1',
  teamId: 'team-1',
  amount: 100,
};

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
      maximumOverseasPlayers: 2,
      minimumLocalPlayers: null,
      minimumUnder22Players: null,
      bidIncrements: {
        mode: 'FIXED_EXACT',
        tiers: [{ below: 200, increment: 10 }],
        aboveLastTier: {
          mode: 'FIXED',
          increment: 20,
        },
      },
    },
    teams: [{ teamCode: 'TEAM1' }],
    players: [{
      playerId: 'player-1',
      basePrice: '100.00',
      isOverseas: false as boolean | null,
    }],
  };

  const auction = {
    id: input.auctionId,
    status: 'ACTIVE',
    phase: 'BIDDING',
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    configurationLockedAt: new Date() as Date | null,
    queueFinalizedAt: new Date() as Date | null,
  };

  const team = {
    id: input.teamId,
    auctionId: input.auctionId,
    ownerUserId: 'owner-1' as string | null,
    squadCompletedAt: null as Date | null,
    squadCompletionSource: null as string | null,
    teamCode: 'TEAM1',
    totalPurse: new Prisma.Decimal('10000.00'),
    remainingPurse: new Prisma.Decimal('10000.00'),
    retentionDeduction: new Prisma.Decimal('0.00'),
  };

  const candidate = {
    id: input.auctionPlayerId,
    auctionId: input.auctionId,
    playerId: 'player-1',
    status: 'LIVE',
    teamId: null,
    soldPrice: null,
    basePrice: new Prisma.Decimal('100.00'),
    biddingEndsAt: new Date(Date.now() + 30000),
  };

  const allocation = {
    auctionId: input.auctionId,
    playerId: 'player-1',
    allocationType: 'AUCTION_POOL',
  };

  const db = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    auctionTeam: {
      findFirst: vi.fn().mockResolvedValue(team),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([candidate]),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue([allocation]),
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
    snapshot, auction, team, candidate,
    allocation, db, tx,
  };
}

describe('official Fresh Squad transactional bid validation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('accepts a valid opening bid', async () => {
    const f = fixture();

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).resolves.toBe(10000n);
  });

  it('accepts an exact subsequent bid', async () => {
    const f = fixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: 'team-2',
      amount: new Prisma.Decimal('100.00'),
    });

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, {
        ...input,
        amount: 110,
      }),
    ).resolves.toBe(11000n);
  });

  it.each([
    'wrong-phase',
    'unlocked-configuration',
    'unfinalized-queue',
    'ownerless-team',
    'unknown-team',
    'wrong-auction-team',
    'wrong-total-purse',
    'retention-deduction',
    'retained-player',
    'wrong-allocation',
    'duplicate-allocation',
    'missing-allocation',
    'duplicate-player',
    'wrong-player-price',
    'unknown-player',
    'wrong-live-player',
    'expired-timer',
    'unknown-eligibility',
    'purse-mismatch',
    'consecutive-bid',
    'wrong-increment',
    'unsupported-local-rule',
    'unsupported-under22-rule',
    'snapshot-failure',
  ])('rejects invalid state: %s', async scenario => {
    const f = fixture();
    let request = { ...input };

    switch (scenario) {
      case 'wrong-phase':
        f.snapshot.auction.phase = 'SET_PREPARATION';
        break;
      case 'unlocked-configuration':
        f.auction.configurationLockedAt = null;
        break;
      case 'unfinalized-queue':
        f.auction.queueFinalizedAt = null;
        break;
      case 'ownerless-team':
        f.team.ownerUserId = null;
        break;
      case 'unknown-team':
        f.team.teamCode = 'UNKNOWN';
        break;
      case 'wrong-auction-team':
        f.team.auctionId = 'other-auction';
        break;
      case 'wrong-total-purse':
        f.team.totalPurse = new Prisma.Decimal('9999.00');
        break;
      case 'retention-deduction':
        f.team.retentionDeduction = new Prisma.Decimal('100.00');
        break;
      case 'retained-player':
        f.db.auctionRetainedPlayer.findMany
          .mockResolvedValue([{ id: 'retained-1' }]);
        break;
      case 'wrong-allocation':
        f.allocation.allocationType = 'RETAINED';
        break;
      case 'duplicate-allocation':
        f.db.auctionPlayerAllocation.findMany
          .mockResolvedValue([f.allocation, f.allocation]);
        break;
      case 'missing-allocation':
        f.db.auctionPlayerAllocation.findMany
          .mockResolvedValue([]);
        break;
      case 'duplicate-player':
        f.db.auctionPlayer.findMany
          .mockResolvedValue([f.candidate, f.candidate]);
        break;
      case 'wrong-player-price':
        f.candidate.basePrice = new Prisma.Decimal('99.00');
        break;
      case 'unknown-player':
        f.candidate.playerId = 'unknown';
        break;
      case 'wrong-live-player':
        f.candidate.id = 'different-live-player';
        break;
      case 'expired-timer':
        f.candidate.biddingEndsAt =
          new Date(Date.now() - 1000);
        break;
      case 'unknown-eligibility':
        f.snapshot.players[0].isOverseas = null;
        break;
      case 'purse-mismatch':
        f.team.remainingPurse = new Prisma.Decimal('9999.00');
        break;
      case 'consecutive-bid':
        f.db.bid.findFirst.mockResolvedValue({
          teamId: input.teamId,
          amount: new Prisma.Decimal('100.00'),
        });
        request = { ...input, amount: 110 };
        break;
      case 'wrong-increment':
        request = { ...input, amount: 101 };
        break;
      case 'unsupported-local-rule':
        Object.assign(f.snapshot.rulebook, {
          minimumLocalPlayers: 1,
        });
        break;
      case 'unsupported-under22-rule':
        Object.assign(f.snapshot.rulebook, {
          minimumUnder22Players: 1,
        });
        break;
      case 'snapshot-failure':
        vi.mocked(loadBoundLiveFreshSquadSnapshots)
          .mockRejectedValueOnce(
            new Error('Snapshot digest mismatch'),
          );
        break;
    }

    const reasons: Record<string, string | RegExp> = {
      'wrong-phase': 'auction is not bidding',
      'unlocked-configuration': 'configuration is not finalized',
      'unfinalized-queue': 'configuration is not finalized',
      'ownerless-team': 'invalid participating team',
      'unknown-team': 'invalid participating team',
      'wrong-auction-team': 'invalid participating team',
      'wrong-total-purse': 'invalid Fresh Squad team purse',
      'retention-deduction': 'invalid Fresh Squad team purse',
      'retained-player': 'unexpected retained players',
      'wrong-allocation': 'invalid player allocation',
      'duplicate-allocation': 'invalid player allocation',
      'missing-allocation': 'invalid auction player inventory',
      'duplicate-player': 'invalid auction player inventory',
      'wrong-player-price': 'player price differs from verified dataset',
      'unknown-player': 'invalid auction player inventory',
      'wrong-live-player': 'invalid live player state',
      'expired-timer': 'invalid live player state',
      'unknown-eligibility': 'missing player eligibility',
      'purse-mismatch': 'team purse reconciliation failed',
      'consecutive-bid': 'consecutive bids from the same team',
      'wrong-increment': /Invalid shared auction rule:/,
      'unsupported-local-rule': 'unsupported additional squad requirements',
      'unsupported-under22-rule': 'unsupported additional squad requirements',
      'snapshot-failure': 'Snapshot digest mismatch',
    };

    expect(reasons[scenario]).toBeDefined();

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, request),
    ).rejects.toThrow(reasons[scenario]);
  });
});

describe('purchased squad reconciliation', () => {
  function purchasedFixture() {
    const f = fixture();

    f.snapshot.players.push({
      playerId: 'player-2',
      basePrice: '100.00',
      isOverseas: true,
    });

    const sold = {
      ...f.candidate,
      id: 'sold-1',
      playerId: 'player-2',
      status: 'SOLD',
      teamId: input.teamId,
      soldPrice: new Prisma.Decimal('200.00'),
    };

    f.db.auctionPlayer.findMany.mockResolvedValue([
      f.candidate,
      sold,
    ]);

    f.db.auctionPlayerAllocation.findMany.mockResolvedValue([
      f.allocation,
      {
        ...f.allocation,
        playerId: 'player-2',
      },
    ]);

    f.team.remainingPurse = new Prisma.Decimal('9800.00');

    return { ...f, sold };
  }

  it('accepts a correctly reconciled purchased squad', async () => {
    const f = purchasedFixture();

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).resolves.toBe(10000n);
  });

  it('rejects incorrect remaining purse', async () => {
    const f = purchasedFixture();

    f.team.remainingPurse = new Prisma.Decimal('9900.00');

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('team purse reconciliation failed');
  });

  it('rejects purchased player below base price', async () => {
    const f = purchasedFixture();

    f.sold.soldPrice = new Prisma.Decimal('50.00');

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('invalid purchased player price');
  });

  it('rejects invalid purchased player status', async () => {
    const f = purchasedFixture();

    f.sold.status = 'QUEUED';

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('invalid purchased squad state');
  });

  it('rejects unresolved purchased player eligibility', async () => {
    const f = purchasedFixture();

    f.snapshot.players[1].isOverseas = null;

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('unresolved purchased player eligibility');
  });

  it('enforces overseas squad limits', async () => {
    const f = purchasedFixture();

    f.snapshot.rulebook.maximumOverseasPlayers = 1;
    f.snapshot.players[0].isOverseas = true;

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('maximum overseas players exceeded');
  });

  it('allows domestic players at the overseas limit', async () => {
    const f = purchasedFixture();

    f.snapshot.rulebook.maximumOverseasPlayers = 1;

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).resolves.toBe(10000n);
  });
});


describe('official Fresh Squad transactional settlement', () => {
  beforeEach(() => vi.clearAllMocks());

  function settlementFixture() {
    const f = fixture();

    f.candidate.biddingEndsAt = new Date(Date.now() - 1000);

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('100.00'),
    });

    return f;
  }

  it('accepts the persisted winning bid after expiry', async () => {
    const f = settlementFixture();

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).resolves.toBe(10000n);
  });

  it('does not require an additional bid increment', async () => {
    const f = settlementFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('110.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, { ...input, amount: 110 },
      ),
    ).resolves.toBe(11000n);
  });

  it('rejects settlement before timer expiry', async () => {
    const f = settlementFixture();
    f.candidate.biddingEndsAt = new Date(Date.now() + 30000);

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('invalid live player state');
  });

  it('rejects settlement without an accepted bid', async () => {
    const f = settlementFixture();
    f.db.bid.findFirst.mockResolvedValue(null);

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('invalid accepted winning team');
  });

  it('rejects settlement for the wrong winning team', async () => {
    const f = settlementFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: 'team-2',
      amount: new Prisma.Decimal('100.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('invalid accepted winning team');
  });

  it('rejects an incorrect settlement amount', async () => {
    const f = settlementFixture();

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, { ...input, amount: 110 },
      ),
    ).rejects.toThrow('accepted winning bid amount mismatch');
  });

  it('rejects accepted prices below verified base price', async () => {
    const f = settlementFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('90.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, { ...input, amount: 90 },
      ),
    ).rejects.toThrow('invalid accepted purchase price');
  });

  it('rejects settlement for an ownerless team', async () => {
    const f = settlementFixture();
    f.team.ownerUserId = null;

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('invalid participating team');
  });

  it('rejects incorrect purse reconciliation', async () => {
    const f = settlementFixture();
    f.team.remainingPurse = new Prisma.Decimal('9900.00');

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('team purse reconciliation failed');
  });

  it('rejects an accepted price exceeding the purse', async () => {
    const f = settlementFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('10100.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, { ...input, amount: 10100 },
      ),
    ).rejects.toThrow('insufficient purse for accepted purchase');
  });

  it('rejects settlement when snapshot verification fails', async () => {
    const f = settlementFixture();

    vi.mocked(loadBoundLiveFreshSquadSnapshots)
      .mockRejectedValueOnce(new Error('Snapshot digest mismatch'));

    await expect(
      validateOfficialFreshSquadSettlementTransaction(f.tx, input),
    ).rejects.toThrow('Snapshot digest mismatch');
  });

  it('continues rejecting new bids after timer expiry', async () => {
    const f = settlementFixture();

    await expect(
      validateOfficialFreshSquadBidTransaction(f.tx, input),
    ).rejects.toThrow('invalid live player state');
  });
});


describe('settlement monetary boundary protection', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    { amount: 100.001, error: 'bid amount precision' },
    { amount: Number.NaN, error: 'bid amount' },
    { amount: Number.POSITIVE_INFINITY, error: 'bid amount' },
    { amount: 0, error: 'bid amount' },
    { amount: -100, error: 'bid amount' },
    { amount: 10000000000, error: 'bid amount' },
  ])(
    'rejects invalid settlement monetary amount: $amount',
    async ({ amount, error }) => {
      const f = fixture();

      f.candidate.biddingEndsAt =
        new Date(Date.now() - 1000);

      f.db.bid.findFirst.mockResolvedValue({
        teamId: input.teamId,
        amount: new Prisma.Decimal('100.00'),
      });

      await expect(
        validateOfficialFreshSquadSettlementTransaction(
          f.tx,
          { ...input, amount },
        ),
      ).rejects.toThrow(error);
    },
  );
});


describe('deterministic transactional bid ordering', () => {
  beforeEach(() => vi.clearAllMocks());

  function expiredFixture() {
    const f = fixture();

    f.candidate.biddingEndsAt =
      new Date(Date.now() - 1000);

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('100.00'),
    });

    return f;
  }

  it('selects the highest valid bid for settlement', async () => {
    const f = expiredFixture();

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, input,
      ),
    ).resolves.toBe(10000n);

    expect(f.db.bid.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          auctionId: input.auctionId,
          auctionPlayerId: input.auctionPlayerId,
          status: 'VALID',
        }),
        orderBy: [
          { amount: 'desc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
      }),
    );
  });

  it('preserves chronological ordering for new bids', async () => {
    const f = fixture();

    f.db.bid.findFirst.mockResolvedValue(null);

    await expect(
      validateOfficialFreshSquadBidTransaction(
        f.tx, input,
      ),
    ).resolves.toBe(10000n);

    expect(f.db.bid.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
      }),
    );
  });

  it('rejects a settlement amount below the selected highest bid', async () => {
    const f = expiredFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: input.teamId,
      amount: new Prisma.Decimal('120.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, input,
      ),
    ).rejects.toThrow(
      'accepted winning bid amount mismatch',
    );
  });

  it('rejects settlement for a team other than the selected winner', async () => {
    const f = expiredFixture();

    f.db.bid.findFirst.mockResolvedValue({
      teamId: 'different-winning-team',
      amount: new Prisma.Decimal('100.00'),
    });

    await expect(
      validateOfficialFreshSquadSettlementTransaction(
        f.tx, input,
      ),
    ).rejects.toThrow(
      'invalid accepted winning team',
    );
  });
});


describe('official Fresh Squad UNSOLD validation', () => {
  beforeEach(() => vi.clearAllMocks());

  function expiredFixture() {
    const f = fixture();

    f.candidate.biddingEndsAt =
      new Date(Date.now() - 1000);

    return f;
  }

  const unsoldInput = {
    auctionId: input.auctionId,
    auctionPlayerId: input.auctionPlayerId,
  };

  it('accepts an expired verified player without valid bids', async () => {
    const f = expiredFixture();

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).resolves.toBeUndefined();

    expect(f.db.auctionTeam.findFirst)
      .not.toHaveBeenCalled();

    expect(f.db.bid.findFirst).toHaveBeenCalledWith({
      where: {
        auctionId: input.auctionId,
        auctionPlayerId: input.auctionPlayerId,
        status: 'VALID',
      },
      select: { id: true },
    });
  });

  it('rejects UNSOLD when an accepted bid exists', async () => {
    const f = expiredFixture();

    f.db.bid.findFirst.mockResolvedValue({
      id: 'accepted-bid',
    });

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow(
      'accepted bid prevents UNSOLD settlement',
    );
  });

  it('rejects an unexpired bidding timer', async () => {
    const f = fixture();

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('invalid live player state');
  });

  it('rejects an invalid bidding deadline', async () => {
    const f = expiredFixture();

    f.candidate.biddingEndsAt = new Date(NaN);

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('invalid live player state');
  });

  it('rejects a non-bidding auction phase', async () => {
    const f = expiredFixture();

    f.snapshot.auction.phase = 'SET_PREPARATION';

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('auction is not bidding');
  });

  it('rejects an unfinalized queue', async () => {
    const f = expiredFixture();

    f.auction.queueFinalizedAt = null;

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow(
      'auction configuration is not finalized',
    );
  });

  it('rejects an unlocked configuration', async () => {
    const f = expiredFixture();

    f.auction.configurationLockedAt = null;

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow(
      'auction configuration is not finalized',
    );
  });

  it('rejects a player absent from the allocated pool', async () => {
    const f = expiredFixture();

    f.db.auctionPlayerAllocation.findMany
      .mockResolvedValue([]);

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('invalid auction player inventory');
  });

  it('rejects a price differing from the verified dataset', async () => {
    const f = expiredFixture();

    f.candidate.basePrice =
      new Prisma.Decimal('110.00');

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow(
      'player price differs from verified dataset',
    );
  });

  it('rejects unexpected retained players', async () => {
    const f = expiredFixture();

    f.db.auctionRetainedPlayer.findMany
      .mockResolvedValue([{ id: 'retained-player' }]);

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('unexpected retained players');
  });

  it('rejects an already settled player', async () => {
    const f = expiredFixture();

    f.candidate.status = 'SOLD';

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow('invalid live player state');
  });

  it('fails closed when snapshot verification fails', async () => {
    const f = expiredFixture();

    vi.mocked(loadBoundLiveFreshSquadSnapshots)
      .mockRejectedValueOnce(
        new Error('Snapshot digest verification failed'),
      );

    await expect(
      validateOfficialFreshSquadUnsoldTransaction(
        f.tx, unsoldInput,
      ),
    ).rejects.toThrow(
      'Snapshot digest verification failed',
    );

    expect(f.db.bid.findFirst).not.toHaveBeenCalled();
  });
});


describe('Emergency pause protection in transactional validation', () => {
  beforeEach(() => vi.clearAllMocks());

  const validators = [
    {
      name: 'BID',
      run: validateOfficialFreshSquadBidTransaction,
    },
    {
      name: 'SOLD',
      run: validateOfficialFreshSquadSettlementTransaction,
    },
    {
      name: 'UNSOLD',
      run: validateOfficialFreshSquadUnsoldTransaction,
    },
  ] as const;

  for (const validator of validators) {
    describe(validator.name, () => {
      it.each([
        {
          status: 'PAUSED',
        },
        {
          emergencyPausedAt: new Date(),
        },
        {
          emergencyPauseRemainingMs: 12345,
        },
        {
          emergencyPausePhase: 'BIDDING',
        },
        {
          emergencyPausePlayerId: input.auctionPlayerId,
        },
      ])('rejects protected state %j', async state => {
        const f = fixture();

        f.db.auction.findUnique.mockResolvedValue({
          ...f.auction,
          ...state,
        });

        await expect(
          validator.run(f.tx, input),
        ).rejects.toThrow(/Auction mutation/);

        expect(f.db.auctionPlayer.findMany)
          .not.toHaveBeenCalled();

        expect(f.db.auctionTeam.findFirst)
          .not.toHaveBeenCalled();

        expect(f.db.bid.findFirst)
          .not.toHaveBeenCalled();
      });
    });
  }
});


describe('Completed-team transactional acquisition protection', () => {
  beforeEach(() => vi.clearAllMocks());

  const completedAt = new Date('2026-12-30T10:00:00Z');

  const operations = [
    {
      name: 'BID',
      validate: validateOfficialFreshSquadBidTransaction,
    },
    {
      name: 'SETTLEMENT',
      validate: validateOfficialFreshSquadSettlementTransaction,
    },
  ] as const;

  for (const operation of operations) {
    describe(operation.name, () => {
      function prepare() {
        const f = fixture();

        if (operation.name === 'SETTLEMENT') {
          f.candidate.biddingEndsAt =
            new Date(Date.now() - 1000);

          f.db.bid.findFirst.mockResolvedValue({
            teamId: input.teamId,
            amount: new Prisma.Decimal('100.00'),
          });
        }

        return f;
      }

      it('allows an incomplete squad', async () => {
        const f = prepare();

        await expect(
          operation.validate(f.tx, input),
        ).resolves.toBe(10000n);
      });

      it.each(['DECLARE', 'AUTO_MAXIMUM'])(
        'blocks acquisition after %s completion',
        async completionSource => {
          const f = prepare();

          f.team.squadCompletedAt = completedAt;
          f.team.squadCompletionSource = completionSource;

          await expect(
            operation.validate(f.tx, input),
          ).rejects.toThrow('Completed squad');

          expect(f.db.bid.findFirst).not.toHaveBeenCalled();
        },
      );

      it.each([
        {
          squadCompletedAt: completedAt,
          squadCompletionSource: null,
        },
        {
          squadCompletedAt: null,
          squadCompletionSource: 'DECLARE',
        },
        {
          squadCompletedAt: completedAt,
          squadCompletionSource: 'REOPEN',
        },
      ])('rejects corrupt completion metadata %j', async patch => {
        const f = prepare();

        Object.assign(f.team, patch);

        await expect(
          operation.validate(f.tx, input),
        ).rejects.toThrow('Invalid persisted squad completion state');

        expect(f.db.bid.findFirst).not.toHaveBeenCalled();
      });
    });
  }
});

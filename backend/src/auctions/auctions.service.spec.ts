import { describe, it, expect, vi } from 'vitest';
import { AuctionsService } from './auctions.service.js';

function setup(initializedTeams: string[] = []) {
  const auction = {
    id: 'test-auction',
    status: 'DRAFT',
    mode: 'EXISTING_LEAGUE',
    leagueId: 'IPL',
    season: '2026',
    selectedTeams: ['MI', 'CSK'],
    leagueRulesId: 'test-rules',
    bidIncrements: {
      mode: 'FIXED_EXACT',
      tiers: [
        { below: 10000000, increment: 500000 },
        { below: 20000000, increment: 1000000 },
        { below: 100000000, increment: 2000000 },
      ],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 2500000,
      },
    },
    leagueRules: {
      verified: true,
      leagueId: 'IPL',
      teamPurse: 1250000000,
    },
  };

  const prisma = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      update: vi.fn().mockResolvedValue(auction),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(
        initializedTeams.map(teamCode => ({ teamCode })),
      ),
    },
    auctionPlayer: {
      count: vi.fn().mockResolvedValue(0),
    },
    $transaction: vi.fn(),
  };

  prisma.$transaction.mockImplementation(
    async callback => callback(prisma),
  );

  const gateway = { emitAuctionStatus: vi.fn() };
  const service = new AuctionsService(prisma as any, gateway as any);

  const select = (selectedTeams: string[]) =>
    service.updateLeagueSelection('test-auction', {
      leagueId: 'IPL',
      season: '2026',
      selectedTeams,
    });

  return { service, prisma, select, gateway };
}

describe('Auction setup validation', () => {
  it('rejects invalid team codes', async () => {
    const { select } = setup();
    await expect(select(['MI', 'ABC']))
      .rejects.toThrow('Invalid team selected');
  });

  it('rejects duplicate teams', async () => {
    const { select } = setup();
    await expect(select(['MI', 'MI']))
      .rejects.toThrow('Duplicate teams');
  });

  it('requires at least two teams', async () => {
    const { select } = setup();
    await expect(select(['MI']))
      .rejects.toThrow('at least two');
  });

  it('accepts valid teams', async () => {
    const { select, prisma } = setup();
    await select(['MI', 'CSK']);
    expect(prisma.auction.update).toHaveBeenCalledOnce();
  });

  it('rejects changes to initialized teams', async () => {
    const { select } = setup(['MI', 'CSK']);
    await expect(select(['MI', 'RCB']))
      .rejects.toThrow('cannot be changed after initialization');
  });

  it('accepts the same initialized teams in another order', async () => {
    const { select, prisma } = setup(['MI', 'CSK']);
    await select(['CSK', 'MI']);
    expect(prisma.auction.update).toHaveBeenCalledOnce();
  });

  it('rejects starting without a bidding snapshot', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      bidIncrements: null,
    } as any);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Bidding configuration must be attached');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('rechecks the bidding snapshot inside the transaction', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique
      .mockResolvedValueOnce(auction)
      .mockResolvedValueOnce({
        ...auction,
        bidIncrements: null,
      } as any);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Bidding configuration must be attached');

    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('prevents starting an empty auction', async () => {
    const { service, prisma } = setup(['MI', 'CSK']);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Add at least one player');

    expect(prisma.auction.update).not.toHaveBeenCalled();
  });

  it('activates a valid auction and emits its status', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const active = {
      id: 'test-auction',
      status: 'ACTIVE',
    };

    prisma.auctionPlayer.count.mockResolvedValue(3);
    prisma.auction.update.mockResolvedValue(active);

    const result = await service.startAuction('test-auction');

    expect(result.status).toBe('ACTIVE');

    expect(prisma.auction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'test-auction', status: 'DRAFT' },
        data: { status: 'ACTIVE' },
      }),
    );

    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
      'test-auction',
      { status: 'ACTIVE', auction: active },
    );
  });
});


describe('Player pool selection', () => {
  const a = '00000000-0000-4000-8000-000000000001';
  const b = '00000000-0000-4000-8000-000000000002';
  const c = '00000000-0000-4000-8000-000000000003';

  function poolSetup(status = 'DRAFT', mode = 'EXISTING_LEAGUE') {
    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          status, mode, leagueId: 'IPL', season: '2026',
        }),
      },
      leagueAuctionPlayer: {
        findMany: vi.fn().mockImplementation(async ({ where }) =>
          [
            { playerId: a, basePrice: 20000000 },
            { playerId: b, basePrice: 5000000 },
          ].filter(p => where.playerId.in.includes(p.playerId))
        ),
      },
      auctionPlayer: {
        count: vi.fn().mockResolvedValue(0),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      bid: {
        count: vi.fn().mockResolvedValue(0),
      },
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const service = new AuctionsService(prisma as any, {} as any);
    const save = (ids: string[]) =>
      service.savePlayerPool('test-auction', ids);

    return { prisma, save };
  }

  it('accepts all eligible players', async () => {
    const { save } = poolSetup();
    expect((await save([a, b])).selectedCount).toBe(2);
  });

  it('allows manual player exclusion', async () => {
    const { save } = poolSetup();
    expect((await save([a])).selectedCount).toBe(1);
  });

  it('allows restoring excluded players', async () => {
    const { save } = poolSetup();
    await save([a]);
    expect((await save([a, b])).selectedCount).toBe(2);
  });

  it('rejects duplicate players', async () => {
    const { save } = poolSetup();
    await expect(save([a, a])).rejects.toThrow('Duplicate');
  });

  it('rejects an empty selection', async () => {
    const { save } = poolSetup();
    await expect(save([])).rejects.toThrow('at least one');
  });

  it('rejects invalid player IDs', async () => {
    const { save } = poolSetup();
    await expect(save(['invalid'])).rejects.toThrow('valid player');
  });

  it('rejects ineligible players without deleting the queue', async () => {
    const { save, prisma } = poolSetup();
    await expect(save([a, c])).rejects.toThrow('ineligible');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('rejects changes to an active auction', async () => {
    const { save } = poolSetup('ACTIVE');
    await expect(save([a])).rejects.toThrow('before the auction starts');
  });

  it('rejects Existing League pool selection in Custom mode', async () => {
    const { save } = poolSetup('DRAFT', 'CUSTOM');
    await expect(save([a])).rejects.toThrow('Existing League');
  });

  it('accepts eligible players without statistics', async () => {
    const { save } = poolSetup();
    expect((await save([a])).selectedCount).toBe(1);
  });

  it('preserves season prices and selected queue order', async () => {
    const { save, prisma } = poolSetup();
    await save([b, a]);

    expect(prisma.auctionPlayer.createMany).toHaveBeenCalledWith({
      data: [
        {
          auctionId: 'test-auction', playerId: b,
          queueOrder: 1, status: 'QUEUED', basePrice: 5000000,
        },
        {
          auctionId: 'test-auction', playerId: a,
          queueOrder: 2, status: 'QUEUED', basePrice: 20000000,
        },
      ],
    });
  });

  it('protects processed player records', async () => {
    const { save, prisma } = poolSetup();
    prisma.auctionPlayer.count.mockResolvedValue(1);
    await expect(save([a])).rejects.toThrow('Processed');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
  });

  it('protects auctions with existing bids', async () => {
    const { save, prisma } = poolSetup();
    prisma.bid.count.mockResolvedValue(1);
    await expect(save([a])).rejects.toThrow('after bidding');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
  });
});

describe('Auction-specific opening bid price', () => {
  function bidSetup(masterPrice: number, auctionPrice: number) {
    const player = {
      id: 'auction-player',
      status: 'LIVE',
      basePrice: auctionPrice,
      biddingEndsAt: new Date(Date.now() + 30000),
      player: {
        id: 'master-player',
        basePrice: masterPrice,
      },
    };

    const team = {
      id: 'test-team',
      remainingPurse: 1250000000,
    };

    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'test-auction',
          status: 'ACTIVE',
          bidIncrements: {
            mode: 'FIXED_EXACT',
            tiers: [
              { below: 10000000, increment: 500000 },
              { below: 20000000, increment: 1000000 },
              { below: 100000000, increment: 2000000 },
            ],
            aboveLastTier: {
              mode: 'FIXED',
              increment: 2500000,
            },
          },
        }),
      },
      auctionPlayer: {
        findFirst: vi.fn().mockResolvedValue(player),
        update: vi.fn().mockResolvedValue(player),
      },
      auctionTeam: {
        findFirst: vi.fn().mockResolvedValue(team),
      },
      bid: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          ...data,
          team,
        })),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: player.id }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = { emitBid: vi.fn() };
    const service = new AuctionsService(prisma as any, gateway as any);

    const bid = (amount: number) =>
      service.placeBid('test-auction', {
        teamId: team.id,
        amount,
      });

    return { bid, prisma, gateway };
  }

  it.each([
    [5000000, 5500000],
    [9500000, 10000000],
    [10000000, 11000000],
    [19000000, 20000000],
    [20000000, 22000000],
    [50000000, 52000000],
    [98000000, 100000000],
    [100000000, 102500000],
    [200000000, 202500000],
    [250000000, 252500000],
  ])('accepts exact next bid from %i to %i', async (current, next) => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.bid.findFirst.mockResolvedValue({
      amount: current,
      teamId: 'previous-team',
    } as any);

    expect(Number((await bid(next)).bid.amount)).toBe(next);
  });

  it.each([102000000, 103000000, 105000000])(
    'rejects incorrect high-value bid %i without side effects',
    async amount => {
      const { bid, prisma, gateway } = bidSetup(5000000, 5000000);

      prisma.bid.findFirst.mockResolvedValue({
        amount: 100000000,
        teamId: 'previous-team',
      } as any);

      await expect(bid(amount)).rejects.toThrow('102500000');

      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
      expect(gateway.emitBid).not.toHaveBeenCalled();
    },
  );

  it('rejects an opening bid above the auction base price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    await expect(bid(21000000)).rejects.toThrow('20000000');
  });

  it('preserves legacy bidding increments', async () => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      id: 'test-auction',
      status: 'ACTIVE',
      bidIncrements: {
        tiers: [{ upTo: 20000000, increment: 1000000 }],
        aboveLastTier: {
          mode: 'AUCTIONEER_DISCRETION',
          minimumIncrement: 2000000,
        },
      },
    } as any);

    prisma.bid.findFirst.mockResolvedValue({
      amount: 20000000,
      teamId: 'previous-team',
    } as any);

    expect(Number((await bid(21000000)).bid.amount)).toBe(21000000);
  });

  it('uses the auction snapshot instead of shared league rules', async () => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      id: 'test-auction',
      status: 'ACTIVE',
      bidIncrements: {
        mode: 'FIXED_EXACT',
        aboveLastTier: { mode: 'FIXED', increment: 2500000 },
      },
      leagueRules: {
        bidIncrements: {
          aboveLastTier: {
            mode: 'AUCTIONEER_DISCRETION',
            minimumIncrement: 2000000,
          },
        },
      },
    } as any);

    prisma.bid.findFirst.mockResolvedValue({
      amount: 100000000,
      teamId: 'previous-team',
    } as any);

    await expect(bid(102000000)).rejects.toThrow('102500000');
    expect(Number((await bid(102500000)).bid.amount)).toBe(102500000);
  });

  it('rejects bidding when the auction snapshot is missing', async () => {
    const { bid, prisma, gateway } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      id: 'test-auction',
      status: 'ACTIVE',
      bidIncrements: null,
    } as any);

    await expect(bid(5000000)).rejects.toThrow('not configured');
    expect(prisma.bid.create).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(gateway.emitBid).not.toHaveBeenCalled();
  });

  it('rejects a master price below the auction price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    await expect(bid(5000000)).rejects.toThrow('20000000');
  });

  it('accepts the higher auction-specific price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    expect(Number((await bid(20000000)).bid.amount)).toBe(20000000);
  });

  it('accepts an auction price below the master price', async () => {
    const { bid } = bidSetup(20000000, 5000000);
    expect(Number((await bid(5000000)).bid.amount)).toBe(5000000);
  });

  it('rejects a bid below the auction-specific price', async () => {
    const { bid } = bidSetup(20000000, 5000000);
    await expect(bid(3000000)).rejects.toThrow('5000000');
  });

  it('does not save, reset or broadcast an invalid bid', async () => {
    const { bid, prisma, gateway } = bidSetup(5000000, 20000000);

    await expect(bid(5000000)).rejects.toThrow();

    expect(prisma.bid.create).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(gateway.emitBid).not.toHaveBeenCalled();
  });

  it('resets the timer to 30 seconds and broadcasts a valid bid', async () => {
    vi.useFakeTimers();

    try {
      const now = new Date('2026-12-02T12:00:00Z');
      vi.setSystemTime(now);

      const { bid, prisma, gateway } = bidSetup(5000000, 20000000);
      await bid(20000000);

      const deadline = new Date(now.getTime() + 30000);

      expect(prisma.auctionPlayer.update).toHaveBeenCalledWith({
        where: { id: 'auction-player' },
        data: { biddingEndsAt: deadline },
      });

      expect(gateway.emitBid).toHaveBeenCalledOnce();
      expect(gateway.emitBid).toHaveBeenCalledWith(
        'test-auction',
        expect.objectContaining({
          amount: 20000000,
          biddingEndsAt: deadline,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Auction player completion timestamps', () => {
  function settlementSetup(sold: boolean, automatic = false) {
    const now = new Date('2026-12-03T10:00:00Z');

    const team = {
      id: 'team-1',
      teamName: 'MI',
      remainingPurse: 1230000000,
    };

    const live = {
      id: 'player-1',
      auctionId: 'auction-1',
      status: 'LIVE',
      completedAt: null,
      queueOrder: 1,
      basePrice: 20000000,
      biddingEndsAt: new Date(now.getTime() - 1000),
      player: { name: 'Test Player' },
    };

    const settled = {
      ...live,
      status: sold ? 'SOLD' : 'UNSOLD',
      completedAt: now,
      team: sold ? team : null,
      soldPrice: sold ? 20000000 : null,
    };

    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({ status: 'ACTIVE' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([live]),
        findFirst: vi.fn()
          .mockResolvedValueOnce(live)
          .mockResolvedValueOnce(automatic ? null : live)
          .mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(settled),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValue(0),
      },
      auctionTeam: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(team),
      },
      bid: {
        findFirst: vi.fn().mockResolvedValue(
          sold ? { teamId: team.id, amount: 20000000, team } : null,
        ),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: live.id }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = {
      emitPlayerSold: vi.fn(),
      emitPlayerUnsold: vi.fn(),
      emitTeamUpdated: vi.fn(),
      emitPlayerLive: vi.fn(),
      emitAuctionStatus: vi.fn(),
    };

    const service = new AuctionsService(prisma as any, gateway as any);

    return { service, prisma, gateway, now, live };
  }

  it.each([
    ['manual SOLD', true, false],
    ['manual UNSOLD', false, false],
    ['automatic SOLD', true, true],
    ['automatic UNSOLD', false, true],
  ] as const)('records completedAt for %s', async (_, sold, automatic) => {
    vi.useFakeTimers();

    try {
      const { service, prisma, gateway, now } =
        settlementSetup(sold, automatic);

      vi.setSystemTime(now);

      if (automatic) {
        await service.processExpiredBiddingTimers();
      } else if (sold) {
        await service.sellPlayer('auction-1');
      } else {
        await service.markPlayerUnsold('auction-1');
      }

      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'player-1',
          auctionId: 'auction-1',
          status: 'LIVE',
        },
        data: {
          status: sold ? 'SOLD' : 'UNSOLD',
          completedAt: now,
          teamId: sold ? 'team-1' : null,
          soldPrice: sold ? 20000000 : null,
        },
      });

      expect(sold ? gateway.emitPlayerSold : gateway.emitPlayerUnsold)
        .toHaveBeenCalledOnce();

      if (sold) {
        expect(gateway.emitPlayerSold).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({
            soldPrice: 20000000,
            result: expect.objectContaining({
              id: 'player-1',
              status: 'SOLD',
              completedAt: now,
              soldPrice: 20000000,
              queueOrder: 1,
              basePrice: 20000000,
            }),
          }),
        );

        const payload = gateway.emitPlayerSold.mock.calls[0][1];
        expect(payload.result).not.toHaveProperty('bids');
      } else {
        expect(gateway.emitPlayerUnsold).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({
            player: expect.objectContaining({
              id: 'player-1',
              status: 'UNSOLD',
              completedAt: now,
              soldPrice: null,
              queueOrder: 1,
              basePrice: 20000000,
            }),
          }),
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not update completion time when sale has no valid bid', async () => {
    const { service, prisma, gateway } = settlementSetup(false);

    await expect(service.sellPlayer('auction-1')).rejects.toThrow('No valid bids');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerSold).not.toHaveBeenCalled();
  });

  it('does not mark a player with a valid bid as UNSOLD', async () => {
    const { service, prisma, gateway } = settlementSetup(true);

    await expect(service.markPlayerUnsold('auction-1'))
      .rejects.toThrow('valid bid');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerUnsold).not.toHaveBeenCalled();
  });

  it('does not set completedAt when activating the next player', async () => {
    const { service, prisma, gateway, live } =
      settlementSetup(false, true);

    const next = {
      ...live,
      id: 'player-2',
      status: 'LIVE',
      completedAt: null,
    };

    prisma.auctionPlayer.findFirst
      .mockReset()
      .mockResolvedValueOnce(live)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: next.id });

    prisma.auctionPlayer.findUnique.mockResolvedValueOnce({
      ...live,
      status: 'UNSOLD',
      completedAt: new Date(),
      team: null,
      soldPrice: null,
    }).mockResolvedValueOnce({
      ...next,
      team: null,
      soldPrice: null,
    });

    await service.processExpiredBiddingTimers();

    const activation = prisma.auctionPlayer.updateMany.mock.calls
      .map(([args]) => args)
      .find(args => args.data.status === 'LIVE');

    expect(activation).toBeDefined();
    expect(activation?.data).not.toHaveProperty('completedAt');
    expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
  });
});

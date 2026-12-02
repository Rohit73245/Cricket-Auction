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

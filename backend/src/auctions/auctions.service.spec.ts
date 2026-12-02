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

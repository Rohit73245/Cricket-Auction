import { describe, expect, it, vi } from 'vitest';
import { AuctionsService } from './auctions.service.js';

const auctionId = 'test-auction';
const playerId = '11111111-1111-4111-8111-111111111111';

const denial =
  'Formatted auctions require their dedicated auction workflow.';

function setup(format: string | undefined) {
  const auction = {
    id: auctionId,
    format,
    status: 'DRAFT',
    phase: 'IDLE',
    mode: 'EXISTING_LEAGUE',
    leagueId: 'IPL',
    season: '2026',
    selectedTeams: ['MI', 'CSK'],
  };

  const write = vi.fn(() => {
    throw new Error('Unexpected mutation');
  });

  const read = vi.fn().mockResolvedValue(auction);

  const prisma = {
    auction: {
      findUnique: read,
      update: write,
      updateMany: write,
    },
    auctionTeam: {
      findMany: vi.fn(),
      createMany: write,
      update: write,
    },
    auctionPlayer: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: write,
      createMany: write,
      update: write,
      updateMany: write,
      deleteMany: write,
    },
    leagueRules: {
      findUnique: vi.fn(),
    },
    player: {
      findUnique: vi.fn(),
    },
    bid: {
      create: write,
      update: write,
      updateMany: write,
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(0),
    $transaction: vi.fn(),
  };

  prisma.$transaction.mockImplementation(
    async callback => callback(prisma),
  );

  const emit = vi.fn();

  const gateway = {
    emitAuctionStatus: emit,
    emitAuctionState: emit,
    emitBid: emit,
    emitPlayerLive: emit,
    emitPlayerSold: emit,
    emitPlayerUnsold: emit,
    emitTeamUpdated: emit,
  };

  const service = new AuctionsService(
    prisma as any,
    gateway as any,
  );

  return { service, prisma, write, read, emit };
}

const operations: {
  name: string;
  run: (service: AuctionsService) => Promise<unknown>;
}[] = [
  {
    name: 'updateLeagueSelection',
    run: service => service.updateLeagueSelection(
      auctionId,
      {
        leagueId: 'IPL',
        season: '2026',
        selectedTeams: ['MI', 'CSK'],
      },
    ),
  },
  {
    name: 'attachLeagueRules',
    run: service => service.attachLeagueRules(auctionId),
  },
  {
    name: 'initializeTeams',
    run: service => service.initializeTeams(auctionId),
  },
  {
    name: 'startAuction',
    run: service => service.startAuction(auctionId),
  },
  {
    name: 'savePlayerPool',
    run: service => service.savePlayerPool(
      auctionId,
      [playerId],
    ),
  },
  {
    name: 'addPlayerToAuction',
    run: service => service.addPlayerToAuction(
      auctionId,
      playerId,
    ),
  },
  {
    name: 'startBidding',
    run: service => service.startBidding(auctionId),
  },
  {
    name: 'restartBiddingTimer',
    run: service => service.restartBiddingTimer(auctionId),
  },
  {
    name: 'placeBid',
    run: service => service.placeBid(
      auctionId,
      { teamId: 'team-mi', amount: 5000000 },
    ),
  },
  {
    name: 'sellPlayer',
    run: service => service.sellPlayer(auctionId),
  },
  {
    name: 'markPlayerUnsold',
    run: service => service.markPlayerUnsold(auctionId),
  },
];

describe.each([
  'FRESH_SQUAD',
  'OFFICIAL_RETENTION',
  'CUSTOM_RETENTION',
  undefined,
])('Legacy mutation protection: format=%s', format => {
  it.each(operations)(
    'rejects $name before mutation or broadcast',
    async ({ name, run }) => {
      const context = setup(format);

      const expectedDenial = [
        'updateLeagueSelection',
        'attachLeagueRules',
        'initializeTeams',
        'startAuction',
      ].includes(name)
        ? 'Auction not found'
        : denial;

      await expect(
        run(context.service),
      ).rejects.toThrow(expectedDenial);

      expect(context.read).toHaveBeenCalled();
      expect(context.write).not.toHaveBeenCalled();
      expect(context.emit).not.toHaveBeenCalled();

      expect(
        context.prisma.auctionTeam.findMany,
      ).not.toHaveBeenCalled();

      expect(
        context.prisma.auctionPlayer.findFirst,
      ).not.toHaveBeenCalled();

      expect(
        context.prisma.leagueRules.findUnique,
      ).not.toHaveBeenCalled();
    },
  );
});

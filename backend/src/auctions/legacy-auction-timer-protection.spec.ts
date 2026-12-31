import { describe, expect, it, vi } from 'vitest';
import { AuctionsService } from './auctions.service.js';

const formats = [
  'FRESH_SQUAD',
  'OFFICIAL_RETENTION',
  'CUSTOM_RETENTION',
] as const;

function setup(
  format: string | null | undefined,
  phase: 'SET_PREPARATION' | 'BIDDING',
  candidates = true,
) {
  const auctionId = 'auction-1';
  const playerId = 'player-1';

  const auction = {
    id: auctionId,
    format,
    status: 'ACTIVE',
    phase,
    currentSetNumber: 1,
    preparationEndsAt: new Date(Date.now() - 60_000),
  };

  const prisma = {
    auction: {
      findMany: vi.fn().mockResolvedValue(
        candidates ? [{ id: auctionId }] : [],
      ),
      findUnique: vi.fn().mockResolvedValue(auction),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(
        candidates ? [{ id: playerId, auctionId }] : [],
      ),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    auctionTeam: {
      update: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    bid: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ id: auctionId }]),
    $transaction: vi.fn(),
  };

  prisma.$transaction.mockImplementation(
    async callback => callback(prisma),
  );

  const gateway = {
    emitAuctionStatus: vi.fn(),
    emitPlayerLive: vi.fn(),
    emitPlayerSold: vi.fn(),
    emitPlayerUnsold: vi.fn(),
    emitTeamUpdated: vi.fn(),
  };

  const service = new AuctionsService(
    prisma as any,
    gateway as any,
  );

  function assertNoSideEffects() {
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(prisma.auction.updateMany).not.toHaveBeenCalled();

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.findUnique).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.count).not.toHaveBeenCalled();

    expect(prisma.auctionTeam.update).not.toHaveBeenCalled();
    expect(prisma.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(prisma.auctionTeam.findUnique).not.toHaveBeenCalled();

    expect(prisma.bid.findFirst).not.toHaveBeenCalled();
    expect(prisma.bid.create).not.toHaveBeenCalled();

    for (const emit of Object.values(gateway)) {
      expect(emit).not.toHaveBeenCalled();
    }
  }

  return {
    service,
    prisma,
    assertNoSideEffects,
  };
}

describe('Legacy automatic timer format isolation', () => {
  it('selects only unformatted preparation candidates', async () => {
    const { service, prisma, assertNoSideEffects } =
      setup(null, 'SET_PREPARATION', false);

    await service.processExpiredPreparationTimers();

    expect(prisma.auction.findMany).toHaveBeenCalledWith({
      where: {
        format: null,
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        preparationEndsAt: {
          lte: expect.any(Date),
        },
      },
      select: { id: true },
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    assertNoSideEffects();
  });

  it('selects only unformatted bidding candidates', async () => {
    const { service, prisma, assertNoSideEffects } =
      setup(null, 'BIDDING', false);

    await service.processExpiredBiddingTimers();

    expect(prisma.auctionPlayer.findMany).toHaveBeenCalledWith({
      where: {
        status: 'LIVE',
        biddingEndsAt: {
          lte: expect.any(Date),
        },
        auction: {
          format: null,
          status: 'ACTIVE',
          phase: 'BIDDING',
        },
      },
      select: {
        id: true,
        auctionId: true,
      },
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    assertNoSideEffects();
  });

  it.each([...formats, undefined])(
    'rejects preparation expiry for format %s after locking',
    async format => {
      const { service, prisma, assertNoSideEffects } =
        setup(format, 'SET_PREPARATION');

      await service.processExpiredPreparationTimers();

      expect(prisma.$transaction).toHaveBeenCalledOnce();
      expect(prisma.$queryRaw).toHaveBeenCalledOnce();
      expect(prisma.auction.findUnique).toHaveBeenCalledOnce();

      expect(
        prisma.$queryRaw.mock.invocationCallOrder[0],
      ).toBeLessThan(
        prisma.auction.findUnique.mock.invocationCallOrder[0],
      );

      assertNoSideEffects();
    },
  );

  it.each([...formats, undefined])(
    'rejects bidding expiry for format %s after locking',
    async format => {
      const { service, prisma, assertNoSideEffects } =
        setup(format, 'BIDDING');

      await service.processExpiredBiddingTimers();

      expect(prisma.$transaction).toHaveBeenCalledOnce();
      expect(prisma.$queryRaw).toHaveBeenCalledOnce();
      expect(prisma.auction.findUnique).toHaveBeenCalledOnce();

      expect(
        prisma.$queryRaw.mock.invocationCallOrder[0],
      ).toBeLessThan(
        prisma.auction.findUnique.mock.invocationCallOrder[0],
      );

      assertNoSideEffects();
    },
  );
});

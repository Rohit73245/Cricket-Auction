import { describe, expect, it, vi } from 'vitest';
import { AuctionsService } from './auctions.service.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const PLAYER = '20000000-0000-4000-8000-000000000001';

function fixture() {
  const candidate = { id: PLAYER, auctionId: AUCTION };

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
  };

  const prisma = {
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([candidate]),
    },

    $transaction: vi.fn(
      async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
    ),
  };

  const settle = vi.fn().mockResolvedValue({
    kind: 'NEXT_PLAYER',
  });

  const service = Object.create(AuctionsService.prototype);

  Object.assign(service, {
    prisma,
    settleLockedFreshSquadPlayer: settle,
    freshSquadSettlementRunning: false,
    freshSquadSettlementCursor: null,
  });

  const execute = () =>
    service.processExpiredFreshSquadBiddingBatch();

  return {
    candidate,
    tx,
    prisma,
    settle,
    service,
    execute,
  };
}

describe('Fresh Squad settlement dispatch', () => {
  it('selects only eligible expired official Fresh Squad rows',
    async () => {
      const f = fixture();

      await f.execute();

      expect(f.prisma.auctionPlayer.findMany)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              status: 'LIVE',
              biddingEndsAt: { lte: expect.any(Date) },
              auction: expect.objectContaining({
                format: 'FRESH_SQUAD',
                mode: 'EXISTING_LEAGUE',
                status: 'ACTIVE',
                phase: 'BIDDING',
                emergencyPausedAt: null,
                emergencyPauseRemainingMs: null,
                emergencyPausePhase: null,
                emergencyPausePlayerId: null,
              }),
            }),
            take: 25,
            orderBy: { id: 'asc' },
          }),
        );
    },
  );

  it('executes settlement in a serializable transaction',
    async () => {
      const f = fixture();

      await f.execute();

      expect(f.prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 15000,
        },
      );

      expect(f.settle).toHaveBeenCalledWith(
        f.tx,
        AUCTION,
        PLAYER,
      );
    },
  );

  it('sets the local lock timeout before settlement', async () => {
    const f = fixture();

    await f.execute();

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);

    expect(
      f.tx.$executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.settle.mock.invocationCallOrder[0],
    );
  });

  it.each([
    'NEXT_PLAYER',
    'SET_PREPARATION',
    'FINAL_REVIEW',
    'POOL_EXHAUSTED',
  ])('returns the committed outcome %s', async (kind) => {
    const f = fixture();

    f.settle.mockResolvedValue({ kind });

    const result = await f.execute();

    expect(result).toMatchObject({
      kind: 'PROCESSED',
      scannedCount: 1,
      outcomes: [{
        auctionId: AUCTION,
        auctionPlayerId: PLAYER,
        kind,
      }],
      nextCursor: null,
    });
  });

  it('returns UNCHANGED for a stale candidate', async () => {
    const f = fixture();

    f.settle.mockResolvedValue(null);

    const result = await f.execute();

    expect(result.outcomes[0].kind).toBe('UNCHANGED');
  });

  it('reports a failed transaction without claiming success',
    async () => {
      const f = fixture();

      f.settle.mockRejectedValue(new Error('Rejected'));

      const result = await f.execute();

      expect(result.outcomes[0].kind).toBe('FAILED');
      expect(f.service.freshSquadSettlementRunning).toBe(false);
    },
  );

  it('rejects invalid candidate identifiers before settlement',
    async () => {
      const f = fixture();

      f.prisma.auctionPlayer.findMany.mockResolvedValue([
        { id: 'invalid', auctionId: AUCTION },
      ]);

      await expect(f.execute()).rejects.toThrow();

      expect(f.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects duplicate candidates before settlement', async () => {
    const f = fixture();

    f.prisma.auctionPlayer.findMany.mockResolvedValue([
      f.candidate,
      f.candidate,
    ]);

    await expect(f.execute()).rejects.toThrow();

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects oversized candidate batches', async () => {
    const f = fixture();

    f.prisma.auctionPlayer.findMany.mockResolvedValue(
      Array.from({ length: 26 }, () => f.candidate),
    );

    await expect(f.execute()).rejects.toThrow();

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns BUSY during overlapping execution', async () => {
    const f = fixture();

    f.service.freshSquadSettlementRunning = true;

    await expect(f.execute()).resolves.toEqual({
      kind: 'BUSY',
    });

    expect(f.prisma.auctionPlayer.findMany)
      .not.toHaveBeenCalled();
  });

  it('releases the running guard after a scan failure',
    async () => {
      const f = fixture();

      f.prisma.auctionPlayer.findMany.mockRejectedValue(
        new Error('Scan failed'),
      );

      await expect(f.execute()).rejects.toThrow('Scan failed');

      expect(f.service.freshSquadSettlementRunning).toBe(false);
    },
  );

  it('does not open transactions for an empty batch', async () => {
    const f = fixture();

    f.prisma.auctionPlayer.findMany.mockResolvedValue([]);

    const result = await f.execute();

    expect(result.scannedCount).toBe(0);
    expect(result.outcomes).toEqual([]);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('advances the cursor after a full batch', async () => {
    const f = fixture();

    const candidates = Array.from({ length: 25 }, (_, i) => ({
      auctionId: AUCTION,
      id: `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    }));

    f.prisma.auctionPlayer.findMany.mockResolvedValue(candidates);

    const result = await f.execute();

    expect(result.scannedCount).toBe(25);
    expect(result.nextCursor).toBe(candidates[24].id);
    expect(f.prisma.$transaction).toHaveBeenCalledTimes(25);
  });

  it('uses the cursor on the next scan and resets after the last page',
    async () => {
      const f = fixture();

      f.service.freshSquadSettlementCursor = PLAYER;
      f.prisma.auctionPlayer.findMany.mockResolvedValue([]);

      await f.execute();

      expect(f.prisma.auctionPlayer.findMany)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              id: { gt: PLAYER },
            }),
          }),
        );

      expect(f.service.freshSquadSettlementCursor).toBeNull();
    },
  );
});

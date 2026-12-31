import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const { recover } = vi.hoisted(() => ({
  recover: vi.fn(),
}));

vi.mock('./fresh-squad-exhaustion-recovery.js', () => ({
  recoverFreshSquadExhaustion: recover,
}));

import {
  processFreshSquadExhaustionBatch,
} from './fresh-squad-exhaustion-processor.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const NEXT = '10000000-0000-4000-8000-000000000002';

function fixture() {
  const prisma = {
    auction: {
      findMany: vi.fn().mockResolvedValue([
        { id: AUCTION },
      ]),
    },
    $transaction: vi.fn(),
  };

  const execute = (after?: string) =>
    processFreshSquadExhaustionBatch(
      prisma as unknown as Parameters<
        typeof processFreshSquadExhaustionBatch
      >[0],
      after,
    );

  return { prisma, execute };
}

describe('Fresh Squad exhaustion recovery processor', () => {
  beforeEach(() => {
    recover.mockReset().mockImplementation(
      async (_prisma, auctionId) => ({
        kind: 'UNCHANGED',
        auctionId,
      }),
    );
  });

  it('scans only eligible official Fresh Squad auctions',
    async () => {
      const f = fixture();

      await f.execute();

      expect(f.prisma.auction.findMany)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              format: 'FRESH_SQUAD',
              mode: 'EXISTING_LEAGUE',
              status: 'ACTIVE',
              phase: 'BIDDING',
              queueFinalizedAt: { not: null },
              emergencyPausedAt: null,
              emergencyPauseRemainingMs: null,
              emergencyPausePhase: null,
              emergencyPausePlayerId: null,
              finalReviewStartedAt: null,
              finalReviewEndsAt: null,
            }),
            select: { id: true },
            orderBy: { id: 'asc' },
            take: 25,
          }),
        );
    },
  );

  it('delegates authoritative recovery to the locked reader',
    async () => {
      const f = fixture();

      await f.execute();

      expect(recover).toHaveBeenCalledExactlyOnceWith(
        f.prisma,
        AUCTION,
      );
    },
  );

  it.each([
    'UNCHANGED',
    'FINAL_REVIEW_REQUIRED',
    'REAUCTION_ELIGIBILITY_REQUIRED',
    'INCOMPLETE_SQUADS',
  ])('preserves recovery outcome %s', async (kind) => {
    const f = fixture();

    recover.mockResolvedValue({
      kind,
      auctionId: AUCTION,
    });

    const result = await f.execute();

    expect(result.outcomes[0]).toMatchObject({
      kind,
      auctionId: AUCTION,
    });
  });

  it('rejects an invalid cursor before scanning', async () => {
    const f = fixture();

    await expect(f.execute('invalid')).rejects.toThrow();

    expect(f.prisma.auction.findMany)
      .not.toHaveBeenCalled();
  });

  it('applies a valid keyset cursor', async () => {
    const f = fixture();

    f.prisma.auction.findMany.mockResolvedValue([
      { id: NEXT },
    ]);

    await f.execute(AUCTION);

    expect(f.prisma.auction.findMany)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { gt: AUCTION },
          }),
        }),
      );
  });

  it('rejects invalid candidate identifiers', async () => {
    const f = fixture();

    f.prisma.auction.findMany.mockResolvedValue([
      { id: 'invalid' },
    ]);

    await expect(f.execute()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it('rejects duplicate candidates before recovery', async () => {
    const f = fixture();

    f.prisma.auction.findMany.mockResolvedValue([
      { id: AUCTION },
      { id: AUCTION },
    ]);

    await expect(f.execute()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it('rejects unordered candidates before recovery', async () => {
    const f = fixture();

    f.prisma.auction.findMany.mockResolvedValue([
      { id: NEXT },
      { id: AUCTION },
    ]);

    await expect(f.execute()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it('rejects candidates at or before the cursor', async () => {
    const f = fixture();

    await expect(f.execute(AUCTION)).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it('rejects oversized batches', async () => {
    const f = fixture();

    f.prisma.auction.findMany.mockResolvedValue(
      Array.from({ length: 26 }, () => ({
        id: AUCTION,
      })),
    );

    await expect(f.execute()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it('returns an empty result when no candidates exist',
    async () => {
      const f = fixture();

      f.prisma.auction.findMany.mockResolvedValue([]);

      expect(await f.execute()).toEqual({
        scannedCount: 0,
        outcomes: [],
        nextCursor: null,
      });

      expect(recover).not.toHaveBeenCalled();
    },
  );

  it('continues after an individual recovery failure',
    async () => {
      const f = fixture();

      f.prisma.auction.findMany.mockResolvedValue([
        { id: AUCTION },
        { id: NEXT },
      ]);

      recover.mockRejectedValueOnce(
        new Error('Recovery failed'),
      );

      const result = await f.execute();

      expect(result.outcomes).toEqual([
        { kind: 'FAILED', auctionId: AUCTION },
        { kind: 'UNCHANGED', auctionId: NEXT },
      ]);
    },
  );

  it('rejects a mismatched recovery result', async () => {
    const f = fixture();

    recover.mockResolvedValue({
      kind: 'UNCHANGED',
      auctionId: NEXT,
    });

    const result = await f.execute();

    expect(result.outcomes).toEqual([
      { kind: 'FAILED', auctionId: AUCTION },
    ]);
  });

  it('returns the next cursor after a full batch', async () => {
    const f = fixture();

    const candidates = Array.from(
      { length: 25 },
      (_, i) => ({
        id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      }),
    );

    f.prisma.auction.findMany.mockResolvedValue(candidates);

    const result = await f.execute();

    expect(result.scannedCount).toBe(25);
    expect(result.nextCursor).toBe(candidates[24].id);
    expect(recover).toHaveBeenCalledTimes(25);
  });

  it('returns a frozen result and outcome collection',
    async () => {
      const f = fixture();

      const result = await f.execute();

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.outcomes)).toBe(true);
      expect(Object.isFrozen(result.outcomes[0])).toBe(true);
    },
  );

  it('propagates scan failure without claiming recovery',
    async () => {
      const f = fixture();

      f.prisma.auction.findMany.mockRejectedValue(
        new Error('Scan failed'),
      );

      await expect(f.execute())
        .rejects.toThrow('Scan failed');

      expect(recover).not.toHaveBeenCalled();
    },
  );
});

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  processFreshSquadPreparationTimer,
} from './fresh-squad-preparation-timer.js';

import {
  processExpiredFreshSquadPreparations,
} from './fresh-squad-preparation-processor.js';

vi.mock('./fresh-squad-preparation-timer.js', () => ({
  processFreshSquadPreparationTimer: vi.fn(),
}));

const adapter = vi.mocked(
  processFreshSquadPreparationTimer,
);

const findMany = vi.fn();

const prisma = {
  auction: { findMany },
  $transaction: vi.fn(),
} as unknown as Pick<
  PrismaClient,
  'auction' | '$transaction'
>;

function id(number: number): string {
  return '00000000-0000-4000-8000-' +
    String(number).padStart(12, '0');
}

function candidate(number: number) {
  return {
    id: id(number),
    preparationEndsAt: new Date(Date.now() - 1000),
  };
}

describe('Internal Fresh Squad preparation dispatch', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    findMany.mockResolvedValue([]);
    adapter.mockResolvedValue(null);
  });

  it('returns an empty immutable batch', async () => {
    const result =
      await processExpiredFreshSquadPreparations(prisma);

    expect(result).toEqual({
      scannedCount: 0,
      outcomes: [],
      nextCursor: null,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.outcomes)).toBe(true);
    expect(adapter).not.toHaveBeenCalled();
  });

  it('restricts selection to eligible official Fresh Squad preparation', async () => {
    await processExpiredFreshSquadPreparations(prisma);

    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        queueMode: 'SET_WISE',
        configurationLockedAt: { not: null },
        queueFinalizedAt: { not: null },
        datasetId: { not: null },
        rulebookId: { not: null },
        preparationEndsAt: { lte: expect.any(Date) },
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
        finalReviewStartedAt: null,
        finalReviewEndsAt: null,
      },
      select: {
        id: true,
        preparationEndsAt: true,
      },
      orderBy: { id: 'asc' },
      take: 25,
    });
  });

  it('delegates to the existing locked transaction adapter', async () => {
    findMany.mockResolvedValue([candidate(1)]);

    const result =
      await processExpiredFreshSquadPreparations(prisma);

    expect(adapter).toHaveBeenCalledExactlyOnceWith(
      prisma, id(1),
    );

    expect(result.outcomes).toEqual([{
      auctionId: id(1),
      kind: 'UNCHANGED',
    }]);
  });

  it('records successful player activation', async () => {
    findMany.mockResolvedValue([candidate(1)]);

    adapter.mockResolvedValueOnce({
      auctionId: id(1),
      phase: 'BIDDING',
      currentSetNumber: 1,
      livePlayerId: id(2),
      biddingStartedAt: new Date().toISOString(),
      biddingEndsAt: new Date(
        Date.now() + 30_000,
      ).toISOString(),
    });

    const result =
      await processExpiredFreshSquadPreparations(prisma);

    expect(result.outcomes[0]?.kind).toBe('PROCESSED');
    expect(Object.isFrozen(result.outcomes[0])).toBe(true);
  });

  it('continues processing after an independent failure', async () => {
    findMany.mockResolvedValue([
      candidate(1), candidate(2),
    ]);

    adapter.mockRejectedValueOnce(
      new Error('Transaction failed'),
    );

    const result =
      await processExpiredFreshSquadPreparations(prisma);

    expect(result.outcomes).toEqual([
      { auctionId: id(1), kind: 'FAILED' },
      { auctionId: id(2), kind: 'UNCHANGED' },
    ]);

    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('returns a cursor for a full batch', async () => {
    findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => candidate(i + 1)),
    );

    const result =
      await processExpiredFreshSquadPreparations(prisma);

    expect(result.scannedCount).toBe(25);
    expect(result.nextCursor).toEqual({
      auctionId: id(25),
    });
  });

  it('continues scanning after the previous cursor', async () => {
    findMany.mockResolvedValue([candidate(26)]);

    const result =
      await processExpiredFreshSquadPreparations(
        prisma, { auctionId: id(25) },
      );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { gt: id(25) },
        }),
      }),
    );

    expect(result.nextCursor).toBeNull();
  });

  it('rejects an invalid cursor before querying', async () => {
    await expect(
      processExpiredFreshSquadPreparations(
        prisma, { auctionId: 'invalid' },
      ),
    ).rejects.toThrow();

    expect(findMany).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...candidate(1), id: 'invalid' }],
    [{ ...candidate(1), preparationEndsAt: null }],
    [{ ...candidate(1), preparationEndsAt: new Date(NaN) }],
    [{
      ...candidate(1),
      preparationEndsAt: new Date(Date.now() + 60_000),
    }],
    [candidate(1), candidate(1)],
    [candidate(2), candidate(1)],
    Array.from({ length: 26 }, (_, i) => candidate(i + 1)),
  ])('rejects invalid batches before any mutation %#', async (...args) => {
    const rows = args;
    findMany.mockResolvedValue(rows);

    await expect(
      processExpiredFreshSquadPreparations(prisma),
    ).rejects.toThrow();

    expect(adapter).not.toHaveBeenCalled();
  });

  it('rejects a candidate behind the cursor', async () => {
    findMany.mockResolvedValue([candidate(1)]);

    await expect(
      processExpiredFreshSquadPreparations(
        prisma, { auctionId: id(2) },
      ),
    ).rejects.toThrow();

    expect(adapter).not.toHaveBeenCalled();
  });
});

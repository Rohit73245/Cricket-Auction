import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
} from '@nestjs/common';

import {
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client.js';

import {
  closeOrRecoverExpiredFreshSquadAuction,
} from './shared-auction-closure-prisma.js';

import {
  FINAL_REVIEW_SCAN_LIMIT,
  processExpiredFreshSquadFinalReviews,
} from './shared-auction-final-review-processor.js';

vi.mock('./shared-auction-closure-prisma.js', () => ({
  closeOrRecoverExpiredFreshSquadAuction: vi.fn(),
}));

const NOW = Date.parse('2026-12-30T12:00:00.000Z');

function id(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function candidate(n: number) {
  return {
    id: id(n),
    finalReviewEndsAt: new Date(NOW - 1000),
  };
}

function fixture(
  rows: Array<{
    id: string;
    finalReviewEndsAt: Date;
  }> = [],
) {
  const findMany = vi.fn().mockResolvedValue(rows);

  const prisma = {
    auction: { findMany },
    $transaction: vi.fn(),
  } as unknown as Pick<PrismaClient, 'auction' | '$transaction'>;

  return { prisma, findMany };
}

function prismaError(
  code: string,
  meta: Record<string, unknown> = {},
) {
  return new Prisma.PrismaClientKnownRequestError(
    'Synthetic transaction error',
    {
      code,
      clientVersion: 'test',
      meta,
    },
  );
}

describe('Restricted automatic final review processor', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockImplementation(async (_prisma, auctionId) => ({
        kind: 'ALREADY_COMPLETED',
        auctionId,
        status: 'COMPLETED',
        phase: 'FINISHED',
        finalReviewStartedAt:
          new Date(NOW - 61000).toISOString(),
        finalReviewEndsAt:
          new Date(NOW - 1000).toISOString(),
      }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('selects only expired official Fresh Squad final reviews', async () => {
    const f = fixture();

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.scannedCount).toBe(0);
    expect(result.nextCursor).toBeNull();

    expect(f.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        mode: 'EXISTING_LEAGUE',
        format: 'FRESH_SQUAD',
        status: 'ACTIVE',
        phase: 'FINAL_REVIEW',
        finalReviewEndsAt: {
          lte: new Date(NOW),
        },
        currentSetNumber: null,
        preparationEndsAt: null,
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
        leagueRulesId: null,
        datasetId: { not: null },
        rulebookId: { not: null },
      }),
      select: {
        id: true,
        finalReviewEndsAt: true,
      },
      orderBy: [
        { finalReviewEndsAt: 'asc' },
        { id: 'asc' },
      ],
      take: FINAL_REVIEW_SCAN_LIMIT,
    });

    expect(closeOrRecoverExpiredFreshSquadAuction)
      .not.toHaveBeenCalled();
  });

  it('delegates closure to the existing recovery-aware transaction', async () => {
    const f = fixture([candidate(1)]);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockResolvedValueOnce({
        kind: 'CLOSED',
        result: {
          auctionId: id(1),
          trigger: 'AUTOMATIC',
          status: 'COMPLETED',
          phase: 'FINISHED',
          finalReviewStartedAt:
            new Date(NOW - 61000).toISOString(),
          finalReviewEndsAt:
            new Date(NOW - 1000).toISOString(),
          totalTeamCount: 2,
          totalPlayerCount: 1,
          soldCount: 0,
          unsoldCount: 0,
          notAuctionedCount: 1,
        },
      });

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes).toEqual([
      {
        auctionId: id(1),
        kind: 'CLOSED',
      },
    ]);

    expect(closeOrRecoverExpiredFreshSquadAuction)
      .toHaveBeenCalledWith(f.prisma, id(1));
  });

  it('recognizes an already completed auction', async () => {
    const f = fixture([candidate(1)]);

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes).toEqual([
      {
        auctionId: id(1),
        kind: 'ALREADY_COMPLETED',
      },
    ]);
  });

  it.each([
    ['P2034', {}],
    ['P2010', { code: '55P03' }],
    ['P2010', { code: '40001' }],
    ['P2010', { code: '40P01' }],
    ['P2010', {
      driverAdapterError: {
        cause: { originalCode: '40P01' },
      },
    }],
  ] as const)(
    'defers recognized concurrency conflict %s',
    async (code, meta) => {
      const f = fixture([candidate(1)]);
      const failure = prismaError(code, { ...meta });

      vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
        .mockRejectedValueOnce(failure);

      const result =
        await processExpiredFreshSquadFinalReviews(f.prisma);

      expect(result.outcomes).toEqual([
        {
          auctionId: id(1),
          kind: 'DEFERRED',
          error: failure,
        },
      ]);

      expect(closeOrRecoverExpiredFreshSquadAuction)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('continues processing independent auctions after a conflict', async () => {
    const f = fixture([
      candidate(1),
      candidate(2),
    ]);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockRejectedValueOnce(prismaError('P2034'));

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes.map(x => x.kind)).toEqual([
      'DEFERRED',
      'ALREADY_COMPLETED',
    ]);
  });

  it('reports integrity rejection instead of treating it as transient', async () => {
    const f = fixture([candidate(1)]);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockRejectedValueOnce(new ConflictException());

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes[0]?.kind).toBe('REJECTED');
  });

  it('does not classify a database constraint failure as transient', async () => {
    const f = fixture([candidate(1)]);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockRejectedValueOnce(
        prismaError('P2010', { code: '23514' }),
      );

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes[0]?.kind).toBe('FAILED');
  });

  it('reports unexpected failures', async () => {
    const f = fixture([candidate(1)]);

    vi.mocked(closeOrRecoverExpiredFreshSquadAuction)
      .mockRejectedValueOnce(new Error('Unexpected failure'));

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.outcomes[0]?.kind).toBe('FAILED');
  });

  it('rejects a future candidate before any closure call', async () => {
    const f = fixture([
      {
        id: id(1),
        finalReviewEndsAt: new Date(NOW + 1),
      },
    ]);

    await expect(
      processExpiredFreshSquadFinalReviews(f.prisma),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(closeOrRecoverExpiredFreshSquadAuction)
      .not.toHaveBeenCalled();
  });

  it('rejects duplicate candidate identities', async () => {
    const f = fixture([
      candidate(1),
      candidate(1),
    ]);

    await expect(
      processExpiredFreshSquadFinalReviews(f.prisma),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(closeOrRecoverExpiredFreshSquadAuction)
      .not.toHaveBeenCalled();
  });

  it('returns keyset continuation for a full batch', async () => {
    const f = fixture(
      Array.from(
        { length: FINAL_REVIEW_SCAN_LIMIT },
        (_, index) => candidate(index + 1),
      ),
    );

    const result =
      await processExpiredFreshSquadFinalReviews(f.prisma);

    expect(result.scannedCount).toBe(FINAL_REVIEW_SCAN_LIMIT);

    expect(result.nextCursor).toEqual({
      auctionId: id(FINAL_REVIEW_SCAN_LIMIT),
      finalReviewEndsAt:
        new Date(NOW - 1000).toISOString(),
    });
  });

  it('uses keyset continuation rather than skipped rows', async () => {
    const f = fixture();

    await processExpiredFreshSquadFinalReviews(
      f.prisma,
      {
        auctionId: id(1),
        finalReviewEndsAt:
          new Date(NOW - 1000).toISOString(),
      },
    );

    expect(f.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            {
              finalReviewEndsAt: {
                gt: new Date(NOW - 1000),
              },
            },
            {
              finalReviewEndsAt: new Date(NOW - 1000),
              id: { gt: id(1) },
            },
          ],
        }),
      }),
    );
  });

  it('rejects malformed continuation timestamps', async () => {
    const f = fixture();

    await expect(
      processExpiredFreshSquadFinalReviews(
        f.prisma,
        {
          auctionId: id(1),
          finalReviewEndsAt: 'invalid',
        },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.findMany).not.toHaveBeenCalled();
  });

  it('propagates candidate query failures', async () => {
    const f = fixture();
    const error = new Error('Candidate query failed');

    f.findMany.mockRejectedValueOnce(error);

    await expect(
      processExpiredFreshSquadFinalReviews(f.prisma),
    ).rejects.toBe(error);

    expect(closeOrRecoverExpiredFreshSquadAuction)
      .not.toHaveBeenCalled();
  });
});

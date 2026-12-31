import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type {
  AuctionsGateway,
} from './auctions.gateway.js';

import {
  AuctionsService,
} from './auctions.service.js';

import {
  closeOrRecoverAuthorizedFreshSquadAuction,
} from './shared-auction-closure-prisma.js';

import {
  processExpiredFreshSquadFinalReviews,
} from './shared-auction-final-review-processor.js';

vi.mock('./shared-auction-closure-prisma.js', () => ({
  closeOrRecoverAuthorizedFreshSquadAuction: vi.fn(),
}));

vi.mock('./shared-auction-final-review-processor.js', () => ({
  processExpiredFreshSquadFinalReviews: vi.fn(),
}));

const AUCTION =
  '00000000-0000-4000-8000-000000000001';

const HOST =
  '00000000-0000-4000-8000-000000000002';

const SESSION =
  '00000000-0000-4000-8000-000000000003';

const authenticated = {
  identity: {
    userId: HOST,
    sessionId: SESSION,
    expiresAt: 2000000000,
  },
} as unknown as AuthenticatedSession;

const recovered = {
  kind: 'ALREADY_COMPLETED',
  auctionId: AUCTION,
  status: 'COMPLETED',
  phase: 'FINISHED',
  finalReviewStartedAt: '2026-12-30T12:00:00.000Z',
  finalReviewEndsAt: '2026-12-30T12:01:00.000Z',
} as const;

const cursor = {
  auctionId: AUCTION,
  finalReviewEndsAt: '2026-12-30T12:01:00.000Z',
};

type Batch = Awaited<
  ReturnType<typeof processExpiredFreshSquadFinalReviews>
>;

const emptyBatch: Batch = {
  scannedCount: 0,
  outcomes: [],
  nextCursor: null,
};

function fixture() {
  const prisma = {} as unknown as PrismaService;
  const gateway = {} as unknown as AuctionsGateway;

  const service = new AuctionsService(prisma, gateway);

  return { prisma, gateway, service };
}

function prismaError(
  code: string,
  meta: Record<string, unknown> = {},
) {
  return new Prisma.PrismaClientKnownRequestError(
    'Synthetic transaction conflict',
    {
      code,
      clientVersion: 'test',
      meta,
    },
  );
}

describe('Internal Fresh Squad closure service', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(closeOrRecoverAuthorizedFreshSquadAuction)
      .mockResolvedValue(recovered);

    vi.mocked(processExpiredFreshSquadFinalReviews)
      .mockResolvedValue(emptyBatch);
  });

  it('delegates host closure with existing authentication evidence', async () => {
    const f = fixture();

    const result =
      await f.service.closeAuthorizedFreshSquadAuction(
        authenticated,
        AUCTION,
      );

    expect(result).toEqual(recovered);

    expect(closeOrRecoverAuthorizedFreshSquadAuction)
      .toHaveBeenCalledWith(
        f.prisma,
        authenticated,
        AUCTION,
      );
  });

  it('preserves authorization failure', async () => {
    const f = fixture();

    const failure = new ForbiddenException(
      'Authorization denied',
    );

    vi.mocked(closeOrRecoverAuthorizedFreshSquadAuction)
      .mockRejectedValueOnce(failure);

    await expect(
      f.service.closeAuthorizedFreshSquadAuction(
        authenticated,
        AUCTION,
      ),
    ).rejects.toBe(failure);
  });

  it('preserves closure integrity rejection', async () => {
    const f = fixture();

    const failure = new ConflictException(
      'Closure integrity rejected',
    );

    vi.mocked(closeOrRecoverAuthorizedFreshSquadAuction)
      .mockRejectedValueOnce(failure);

    await expect(
      f.service.closeAuthorizedFreshSquadAuction(
        authenticated,
        AUCTION,
      ),
    ).rejects.toBe(failure);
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
    'preserves concurrency classification %s',
    async (code, meta) => {
      const f = fixture();

      vi.mocked(closeOrRecoverAuthorizedFreshSquadAuction)
        .mockRejectedValueOnce(
          prismaError(code, { ...meta }),
        );

      await expect(
        f.service.closeAuthorizedFreshSquadAuction(
          authenticated,
          AUCTION,
        ),
      ).rejects.toThrow(/conflicted with another transaction/);

      expect(closeOrRecoverAuthorizedFreshSquadAuction)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('does not swallow unrelated database errors', async () => {
    const f = fixture();

    const failure = prismaError(
      'P2010',
      { code: '23514' },
    );

    vi.mocked(closeOrRecoverAuthorizedFreshSquadAuction)
      .mockRejectedValueOnce(failure);

    await expect(
      f.service.closeAuthorizedFreshSquadAuction(
        authenticated,
        AUCTION,
      ),
    ).rejects.toBe(failure);
  });

  it('begins an automatic batch without a cursor', async () => {
    const f = fixture();

    const result =
      await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(result).toEqual({
      kind: 'PROCESSED',
      ...emptyBatch,
    });

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenCalledWith(f.prisma, undefined);
  });

  it('continues the scan and resets after the final batch', async () => {
    const f = fixture();

    vi.mocked(processExpiredFreshSquadFinalReviews)
      .mockResolvedValueOnce({
        scannedCount: 25,
        outcomes: [],
        nextCursor: cursor,
      })
      .mockResolvedValueOnce(emptyBatch);

    await f.service.processExpiredFreshSquadFinalReviewBatch();
    await f.service.processExpiredFreshSquadFinalReviewBatch();
    await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenNthCalledWith(1, f.prisma, undefined);

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenNthCalledWith(2, f.prisma, cursor);

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenNthCalledWith(3, f.prisma, undefined);
  });

  it('prevents overlapping local processing batches', async () => {
    const f = fixture();

    let release!: (value: Batch) => void;

    vi.mocked(processExpiredFreshSquadFinalReviews)
      .mockImplementationOnce(
        () => new Promise<Batch>(resolve => {
          release = resolve;
        }),
      );

    const first =
      f.service.processExpiredFreshSquadFinalReviewBatch();

    const overlapping =
      await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(overlapping).toEqual({
      kind: 'BUSY',
    });

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenCalledTimes(1);

    release(emptyBatch);

    await first;

    await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenCalledTimes(2);
  });

  it('releases the local processing guard after query failure', async () => {
    const f = fixture();

    const failure = new Error('Candidate query failed');

    vi.mocked(processExpiredFreshSquadFinalReviews)
      .mockRejectedValueOnce(failure);

    await expect(
      f.service.processExpiredFreshSquadFinalReviewBatch(),
    ).rejects.toBe(failure);

    const result =
      await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(result.kind).toBe('PROCESSED');

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenCalledTimes(2);
  });

  it('preserves the last verified cursor after a failed batch', async () => {
    const f = fixture();

    vi.mocked(processExpiredFreshSquadFinalReviews)
      .mockResolvedValueOnce({
        scannedCount: 25,
        outcomes: [],
        nextCursor: cursor,
      })
      .mockRejectedValueOnce(new Error('Batch query failed'));

    await f.service.processExpiredFreshSquadFinalReviewBatch();

    await expect(
      f.service.processExpiredFreshSquadFinalReviewBatch(),
    ).rejects.toThrow('Batch query failed');

    await f.service.processExpiredFreshSquadFinalReviewBatch();

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenNthCalledWith(2, f.prisma, cursor);

    expect(processExpiredFreshSquadFinalReviews)
      .toHaveBeenNthCalledWith(3, f.prisma, cursor);
  });

  it('preserves the active legacy-only scheduler', async () => {
    const f = fixture();

    const bidding = vi.spyOn(
      f.service,
      'processExpiredBiddingTimers',
    ).mockResolvedValue(undefined);

    const preparation = vi.spyOn(
      f.service,
      'processExpiredPreparationTimers',
    ).mockResolvedValue(undefined);

    await f.service.processAuctionTimers();

    expect(bidding).toHaveBeenCalledTimes(1);
    expect(preparation).toHaveBeenCalledTimes(1);

    expect(processExpiredFreshSquadFinalReviews)
      .not.toHaveBeenCalled();
  });
});

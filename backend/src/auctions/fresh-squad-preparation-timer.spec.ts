import {
  afterEach,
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
  enterFreshSquadFinalReview,
  type FinalReviewEntryResult,
} from './shared-auction-final-review-prisma.js';

vi.mock('./shared-auction-final-review-prisma.js', () => ({
  enterFreshSquadFinalReview: vi.fn(),
}));

const lifecycle = vi.mocked(enterFreshSquadFinalReview);

describe('Fresh Squad preparation timer transaction', () => {
  const auctionId =
    '11111111-1111-4111-8111-111111111111';

  const playerId =
    '22222222-2222-4222-8222-222222222222';

  const rowId =
    '33333333-3333-4333-8333-333333333333';

  const now = new Date('2026-12-30T12:00:00.000Z');

  const auction = {
    id: auctionId,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'SET_PREPARATION',
    queueMode: 'SET_WISE',
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    configurationLockedAt:
      new Date('2026-12-29T10:00:00Z'),
    queueFinalizedAt:
      new Date('2026-12-29T11:00:00Z'),
    datasetId: 'dataset-id',
    rulebookId: 'rulebook-id',
    currentSetNumber: 3,
    preparationEndsAt: new Date(now.getTime()),
  };

  const player = {
    id: rowId,
    auctionId,
    playerId,
    queueOrder: 5,
    setNumber: 3,
    status: 'QUEUED',
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
  };

  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    auction: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    auctionPlayer: {
      count: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    auctionPlayerAllocation: {
      findUnique: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  const processTimer = () =>
    processFreshSquadPreparationTimer(
      prisma,
      auctionId,
    );

  function expectNoWrites() {
    expect(tx.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.auction.updateMany)
      .not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.resetAllMocks();

    lifecycle.mockResolvedValue({
      action: 'CONTINUE',
      allowNewPlayerActivation: true,
    });
    vi.useFakeTimers();
    vi.setSystemTime(now);

    transaction.mockImplementation(
      async callback => callback(tx),
    );

    tx.$executeRaw.mockResolvedValue(0);
    tx.$queryRaw.mockResolvedValue([{ id: auctionId }]);

    tx.auction.findUnique.mockResolvedValue({
      ...auction,
    });

    tx.auctionPlayer.count.mockResolvedValue(0);

    tx.auctionPlayer.findFirst.mockResolvedValue({
      ...player,
    });

    tx.auctionPlayerAllocation.findUnique.mockResolvedValue({
      auctionId,
      playerId,
      allocationType: 'AUCTION_POOL',
    });

    tx.auctionPlayer.updateMany.mockResolvedValue({
      count: 1,
    });

    tx.auction.updateMany.mockResolvedValue({
      count: 1,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not progress an emergency paused auction', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      status: 'PAUSED',
      emergencyPausedAt: new Date(now.getTime() - 1000),
      emergencyPauseRemainingMs: 12345,
      emergencyPausePhase: 'SET_PREPARATION',
    });

    expect(await processTimer()).toBeNull();

    expectNoWrites();

    expect(tx.auctionPlayer.count)
      .not.toHaveBeenCalled();
  });

  it.each([
    { emergencyPausedAt: new Date() },
    { emergencyPauseRemainingMs: 12345 },
    { emergencyPausePhase: 'SET_PREPARATION' },
    { emergencyPausePlayerId: rowId },
    { emergencyPauseRemainingMs: undefined },
  ])('rejects inconsistent active pause metadata %j', async state => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      ...state,
    });

    await expect(processTimer())
      .rejects.toThrow('blocked by emergency pause metadata');

    expectNoWrites();

    expect(tx.auctionPlayer.count)
      .not.toHaveBeenCalled();
  });

  it('requires cleared pause metadata in the conditional update', async () => {
    await processTimer();

    expect(tx.auction.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          status: 'ACTIVE',
          phase: 'SET_PREPARATION',
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
        }),
      }));
  });

  it('starts bidding exactly at preparation expiry', async () => {
    const result = await processTimer();

    expect(result).toEqual({
      auctionId,
      phase: 'BIDDING',
      currentSetNumber: 3,
      livePlayerId: rowId,
      biddingStartedAt: now.toISOString(),
      biddingEndsAt: new Date(
        now.getTime() + 30_000,
      ).toISOString(),
    });

    expect(tx.auctionPlayer.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(tx.auction.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('uses Serializable transaction isolation', async () => {
    await processTimer();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('locks the auction before reading its state', async () => {
    await processTimer();

    expect(
      tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.auction.findUnique.mock.invocationCallOrder[0],
    );

    const sql = String(
      tx.$queryRaw.mock.calls[0][0],
    );

    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain('"Auction"');
  });

  it('does not modify finalized player metadata', async () => {
    await processTimer();

    const write =
      tx.auctionPlayer.updateMany.mock.calls[0][0];

    expect(write.where).toMatchObject({
      id: rowId,
      auctionId,
      queueOrder: 5,
      status: 'QUEUED',
      setNumber: 3,
    });

    expect(Object.keys(write.data).sort()).toEqual([
      'biddingEndsAt',
      'biddingStartedAt',
      'status',
    ]);

    expect(write.data.status).toBe('LIVE');
  });

  it('clears preparation only after the player update', async () => {
    await processTimer();

    expect(
      tx.auctionPlayer.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.auction.updateMany.mock.invocationCallOrder[0],
    );

    expect(tx.auction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: auctionId,
          format: 'FRESH_SQUAD',
          status: 'ACTIVE',
          phase: 'SET_PREPARATION',
          preparationEndsAt: auction.preparationEndsAt,
        }),
        data: {
          phase: 'BIDDING',
          preparationEndsAt: null,
        },
      }),
    );
  });

  it('selects the earliest queued player', async () => {
    await processTimer();

    expect(tx.auctionPlayer.findFirst)
      .toHaveBeenCalledWith({
        where: {
          auctionId,
          status: 'QUEUED',
        },
        orderBy: {
          queueOrder: 'asc',
        },
      });
  });

  it('does not start bidding before expiry', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      preparationEndsAt: new Date(now.getTime() + 1),
    });

    expect(await processTimer()).toBeNull();

    expect(tx.auctionPlayer.count)
      .not.toHaveBeenCalled();

    expectNoWrites();
  });

  it('handles an overdue preparation timer', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      preparationEndsAt: new Date(now.getTime() - 5000),
    });

    const result = await processTimer();

    expect(result?.phase).toBe('BIDDING');

    if (result?.phase !== 'BIDDING') {
      throw new Error('Expected bidding transition');
    }

    expect(result.biddingEndsAt).toBe(
      new Date(now.getTime() + 30_000).toISOString(),
    );
  });

  it('ignores a missing auction lock', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    expect(await processTimer()).toBeNull();

    expect(tx.auction.findUnique)
      .not.toHaveBeenCalled();

    expectNoWrites();
  });

  it('ignores a missing auction', async () => {
    tx.auction.findUnique.mockResolvedValue(null);

    expect(await processTimer()).toBeNull();
    expectNoWrites();
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { status: 'DRAFT' },
    { status: 'COMPLETED' },
    { phase: 'BIDDING' },
  ])('ignores incompatible auction state %j', async patch => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      ...patch,
    });

    expect(await processTimer()).toBeNull();
    expectNoWrites();
  });

  it.each([
    { queueMode: 'ALL_PLAYERS' },
    { configurationLockedAt: null },
    { queueFinalizedAt: null },
    { datasetId: null },
    { rulebookId: null },
    { preparationEndsAt: null },
    { currentSetNumber: null },
    { currentSetNumber: 0 },
  ])('rejects invalid preparation state %j', async patch => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      ...patch,
    });

    await expect(processTimer()).rejects.toThrow(
      'Invalid Fresh Squad preparation state.',
    );

    expectNoWrites();
  });

  it('rejects an existing live player', async () => {
    tx.auctionPlayer.count.mockResolvedValue(1);

    await expect(processTimer()).rejects.toThrow(
      'Unexpected live player during preparation.',
    );

    expectNoWrites();
  });

  it('rejects a missing queued player', async () => {
    tx.auctionPlayer.findFirst.mockResolvedValue(null);

    await expect(processTimer()).rejects.toThrow(
      'Invalid first player of the prepared set.',
    );

    expectNoWrites();
  });

  it.each([
    { setNumber: 4 },
    { teamId: 'unexpected-team' },
    { soldPrice: '100.00' },
    { biddingStartedAt: now },
  ])('rejects invalid queued player state %j', async patch => {
    tx.auctionPlayer.findFirst.mockResolvedValue({
      ...player,
      ...patch,
    });

    await expect(processTimer()).rejects.toThrow(
      'Invalid first player of the prepared set.',
    );

    expectNoWrites();
  });

  it('rejects a missing allocation', async () => {
    tx.auctionPlayerAllocation.findUnique
      .mockResolvedValue(null);

    await expect(processTimer()).rejects.toThrow(
      'Missing Fresh Squad player allocation.',
    );

    expectNoWrites();
  });

  it('rejects a retained player allocation', async () => {
    tx.auctionPlayerAllocation.findUnique
      .mockResolvedValue({
        auctionId,
        playerId,
        allocationType: 'RETAINED',
      });

    await expect(processTimer()).rejects.toThrow(
      'Missing Fresh Squad player allocation.',
    );

    expectNoWrites();
  });

  it('rejects a failed conditional player update', async () => {
    tx.auctionPlayer.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(processTimer()).rejects.toThrow(
      'Prepared player state changed.',
    );

    expect(tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a failed conditional auction update', async () => {
    tx.auction.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(processTimer()).rejects.toThrow(
      'Preparation auction state changed.',
    );
  });

  it('does not return success after a commit failure', async () => {
    transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      throw new Error('Synthetic commit failure');
    });

    await expect(processTimer()).rejects.toThrow(
      'Synthetic commit failure',
    );
  });

  function reviewResult(
    action:
      | 'ENTER_FINAL_REVIEW'
      | 'ALREADY_IN_FINAL_REVIEW' = 'ENTER_FINAL_REVIEW',
  ): Extract<
    FinalReviewEntryResult,
    { phase: 'FINAL_REVIEW' }
  > {
    return {
      action,
      allowNewPlayerActivation: false,
      auctionId,
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt: now.toISOString(),
      finalReviewEndsAt:
        new Date(now.getTime() + 60_000).toISOString(),
      durationMs: 60_000,
    };
  }

  it('evaluates completion under the existing transaction', async () => {
    await processTimer();

    expect(lifecycle).toHaveBeenCalledExactlyOnceWith(
      tx,
      auctionId,
      { kind: 'LIVE' },
    );

    expect(
      tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      lifecycle.mock.invocationCallOrder[0],
    );

    expect(
      lifecycle.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.auctionPlayer.findFirst.mock.invocationCallOrder[0],
    );
  });

  it.each([
    'ENTER_FINAL_REVIEW',
    'ALREADY_IN_FINAL_REVIEW',
  ] as const)(
    'prevents new activation for %s',
    async action => {
      const review = reviewResult(action);

      lifecycle.mockResolvedValue(review);

      expect(await processTimer()).toEqual(review);

      expect(tx.auctionPlayer.findFirst)
        .not.toHaveBeenCalled();

      expect(tx.auctionPlayerAllocation.findUnique)
        .not.toHaveBeenCalled();

      expectNoWrites();
    },
  );

  it('blocks activation with outstanding obligations', async () => {
    lifecycle.mockResolvedValue({
      action: 'RESOLVE_OUTSTANDING',
      allowNewPlayerActivation: false,
    });

    await expect(processTimer()).rejects.toThrow(
      'Preparation blocked by outstanding obligations.',
    );

    expect(tx.auctionPlayer.findFirst)
      .not.toHaveBeenCalled();

    expectNoWrites();
  });

  it('rejects a review belonging to another auction', async () => {
    lifecycle.mockResolvedValue({
      ...reviewResult(),
      auctionId: 'another-auction',
    });

    await expect(processTimer()).rejects.toThrow(
      'Unexpected final review result.',
    );

    expectNoWrites();
  });

  it('fails closed if lifecycle validation fails', async () => {
    lifecycle.mockRejectedValue(
      new Error('Invalid completion state'),
    );

    await expect(processTimer()).rejects.toThrow(
      'Invalid completion state',
    );

    expect(tx.auctionPlayer.findFirst)
      .not.toHaveBeenCalled();

    expectNoWrites();
  });

  it('does not evaluate lifecycle before preparation expiry', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction,
      preparationEndsAt: new Date(now.getTime() + 1),
    });

    expect(await processTimer()).toBeNull();

    expect(lifecycle).not.toHaveBeenCalled();

    expectNoWrites();
  });

  it('requires empty review metadata during normal activation', async () => {
    await processTimer();

    expect(tx.auction.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          finalReviewStartedAt: null,
          finalReviewEndsAt: null,
        }),
      }));
  });

});

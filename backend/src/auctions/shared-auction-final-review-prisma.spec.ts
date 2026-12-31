import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  enterFreshSquadFinalReview,
} from './shared-auction-final-review-prisma.js';

import {
  readOfficialFreshSquadAllTeamsState,
} from './shared-auction-all-teams-state.js';

vi.mock('./shared-auction-all-teams-state.js', () => ({
  readOfficialFreshSquadAllTeamsState: vi.fn(),
}));

const readState = vi.mocked(
  readOfficialFreshSquadAllTeamsState,
);

type TrustedState = Awaited<
  ReturnType<typeof readOfficialFreshSquadAllTeamsState>
>;

const AUCTION_ID =
  '10000000-0000-4000-8000-000000000001';

const PLAYER_ID =
  '10000000-0000-4000-8000-000000000002';

const NOW =
  new Date('2026-12-30T11:30:00.000Z');

const START =
  new Date('2026-12-30T11:29:30.000Z');

const END =
  new Date('2026-12-30T11:30:30.000Z');

function auctionFixture(
  patch: Record<string, unknown> = {},
) {
  return {
    id: AUCTION_ID,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    configurationLockedAt:
      new Date('2026-12-30T09:00:00.000Z'),
    queueFinalizedAt:
      new Date('2026-12-30T09:01:00.000Z'),
    datasetId:
      '10000000-0000-4000-8000-000000000003',
    rulebookId:
      '10000000-0000-4000-8000-000000000004',
    currentSetNumber: null,
    preparationEndsAt: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    ...patch,
  };
}

function stateFixture(
  patch: Record<string, unknown> = {},
): TrustedState {
  return {
    auctionId: AUCTION_ID,
    phase: 'BIDDING',
    totalTeamCount: 2,
    completedTeamCount: 2,
    incompleteTeamCount: 0,
    allTeamsCompleted: true,
    stopNewPlayerActivation: true,
    readyForFinalReview: true,
    hasOutstandingSettlement: false,
    hasOutstandingRtmObligation: false,
    ...patch,
  } as unknown as TrustedState;
}

function fixture(
  patch: Record<string, unknown> = {},
) {
  const auction = auctionFixture(patch);

  const mock = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    auctionPlayer: {
      count: vi.fn().mockResolvedValue(0),
    },
  };

  const tx = mock as unknown as
    Prisma.TransactionClient;

  return { auction, mock, tx };
}

function reviewFixture(
  patch: Record<string, unknown> = {},
) {
  return fixture({
    phase: 'FINAL_REVIEW',
    finalReviewStartedAt: START,
    finalReviewEndsAt: END,
    ...patch,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.resetAllMocks();
  readState.mockResolvedValue(stateFixture());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Atomic final review entry adapter', () => {
  it('continues when some teams are incomplete', async () => {
    const f = fixture();

    readState.mockResolvedValue(stateFixture({
      completedTeamCount: 1,
      incompleteTeamCount: 1,
      allTeamsCompleted: false,
      stopNewPlayerActivation: false,
      readyForFinalReview: false,
    }));

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).resolves.toEqual({
      action: 'CONTINUE',
      allowNewPlayerActivation: true,
    });

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    [true, false],
    [false, true],
    [true, true],
  ])(
    'blocks activation with settlement=%s RTM=%s',
    async (settlement, rtm) => {
      const f = fixture();

      readState.mockResolvedValue(stateFixture({
        hasOutstandingSettlement: settlement,
        hasOutstandingRtmObligation: rtm,
        readyForFinalReview: false,
      }));

      await expect(
        enterFreshSquadFinalReview(f.tx, AUCTION_ID),
      ).resolves.toEqual({
        action: 'RESOLVE_OUTSTANDING',
        allowNewPlayerActivation: false,
      });

      expect(f.mock.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('enters review with an exact 60-second deadline', async () => {
    const f = fixture();

    const result = await enterFreshSquadFinalReview(
      f.tx,
      AUCTION_ID,
      {
        kind: 'POST_SETTLEMENT',
        settledPlayerId: PLAYER_ID,
      },
    );

    expect(result).toEqual({
      action: 'ENTER_FINAL_REVIEW',
      allowNewPlayerActivation: false,
      auctionId: AUCTION_ID,
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt:
        '2026-12-30T11:30:00.000Z',
      finalReviewEndsAt:
        '2026-12-30T11:31:00.000Z',
      durationMs: 60_000,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.mock.auction.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('passes the exact settlement context to the trusted reader', async () => {
    const f = fixture();

    const context = {
      kind: 'POST_SETTLEMENT' as const,
      settledPlayerId: PLAYER_ID,
    };

    await enterFreshSquadFinalReview(
      f.tx,
      AUCTION_ID,
      context,
    );

    expect(readState).toHaveBeenCalledWith(
      f.tx,
      AUCTION_ID,
      context,
    );
  });

  it('enters review from set preparation', async () => {
    const f = fixture({
      phase: 'SET_PREPARATION',
      currentSetNumber: 2,
      preparationEndsAt: END,
    });

    readState.mockResolvedValue(stateFixture({
      phase: 'SET_PREPARATION',
    }));

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).resolves.toMatchObject({
      action: 'ENTER_FINAL_REVIEW',
    });

    expect(f.mock.auction.updateMany)
      .toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: AUCTION_ID,
          phase: 'SET_PREPARATION',
          currentSetNumber: 2,
          preparationEndsAt: END,
        }),
        data: expect.objectContaining({
          phase: 'FINAL_REVIEW',
          currentSetNumber: null,
          preparationEndsAt: null,
        }),
      });
  });

  it('uses exact compare-and-set lifecycle protection', async () => {
    const f = fixture();

    await enterFreshSquadFinalReview(
      f.tx,
      AUCTION_ID,
    );

    expect(f.mock.auction.updateMany)
      .toHaveBeenCalledWith({
        where: {
          id: AUCTION_ID,
          format: 'FRESH_SQUAD',
          mode: 'EXISTING_LEAGUE',
          status: 'ACTIVE',
          phase: 'BIDDING',
          configurationLockedAt:
            f.auction.configurationLockedAt,
          queueFinalizedAt:
            f.auction.queueFinalizedAt,
          datasetId: f.auction.datasetId,
          rulebookId: f.auction.rulebookId,
          currentSetNumber: null,
          preparationEndsAt: null,
          finalReviewStartedAt: null,
          finalReviewEndsAt: null,
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
        },
        data: {
          phase: 'FINAL_REVIEW',
          currentSetNumber: null,
          preparationEndsAt: null,
          finalReviewStartedAt: NOW,
          finalReviewEndsAt: new Date(
            NOW.getTime() + 60_000,
          ),
        },
      });
  });

  it('preserves the persisted deadline on retry', async () => {
    const f = reviewFixture();

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).resolves.toEqual({
      action: 'ALREADY_IN_FINAL_REVIEW',
      allowNewPlayerActivation: false,
      auctionId: AUCTION_ID,
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt: START.toISOString(),
      finalReviewEndsAt: END.toISOString(),
      durationMs: 60_000,
    });

    expect(readState).not.toHaveBeenCalled();

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('does not restart an expired review', async () => {
    const f = reviewFixture();

    vi.setSystemTime(
      new Date(END.getTime() + 10_000),
    );

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).resolves.toMatchObject({
      action: 'ALREADY_IN_FINAL_REVIEW',
      finalReviewEndsAt: END.toISOString(),
    });

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    ['missing auction', null],
    ['wrong auction ID', auctionFixture({
      id: PLAYER_ID,
    })],
    ['legacy auction', auctionFixture({
      format: null,
    })],
    ['custom auction', auctionFixture({
      mode: 'CUSTOM',
    })],
    ['paused auction', auctionFixture({
      status: 'PAUSED',
    })],
    ['completed auction', auctionFixture({
      status: 'COMPLETED',
    })],
    ['unlocked configuration', auctionFixture({
      configurationLockedAt: null,
    })],
    ['unfinalized queue', auctionFixture({
      queueFinalizedAt: null,
    })],
    ['invalid lock ordering', auctionFixture({
      queueFinalizedAt: new Date(0),
    })],
    ['missing dataset', auctionFixture({
      datasetId: null,
    })],
    ['missing rulebook', auctionFixture({
      rulebookId: null,
    })],
    ['unsupported phase', auctionFixture({
      phase: 'IDLE',
    })],
    ['pause metadata', auctionFixture({
      emergencyPauseRemainingMs: 1000,
    })],
    ['existing review timestamp', auctionFixture({
      finalReviewStartedAt: START,
    })],
  ])(
    'rejects %s without writes',
    async (_name, auction) => {
      const f = fixture();

      f.mock.auction.findUnique
        .mockResolvedValue(auction);

      await expect(
        enterFreshSquadFinalReview(f.tx, AUCTION_ID),
      ).rejects.toThrow();

      expect(readState).not.toHaveBeenCalled();

      expect(f.mock.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    ['wrong auction', { auctionId: PLAYER_ID }],
    ['wrong phase', { phase: 'SET_PREPARATION' }],
    ['inconsistent completion', {
      allTeamsCompleted: false,
    }],
  ])(
    'rejects trusted reader inconsistency: %s',
    async (_name, patch) => {
      const f = fixture();

      readState.mockResolvedValue(
        stateFixture(patch),
      );

      await expect(
        enterFreshSquadFinalReview(f.tx, AUCTION_ID),
      ).rejects.toThrow();

      expect(f.mock.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects unresolved live players before entry', async () => {
    const f = fixture();

    f.mock.auctionPlayer.count.mockResolvedValue(1);

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).rejects.toThrow();

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a live player during persisted review', async () => {
    const f = reviewFixture();

    f.mock.auctionPlayer.count.mockResolvedValue(1);

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).rejects.toThrow();

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    ['missing start', {
      finalReviewStartedAt: null,
    }],
    ['incorrect duration', {
      finalReviewEndsAt: new Date(
        END.getTime() + 1000,
      ),
    }],
    ['remaining preparation timer', {
      preparationEndsAt: END,
    }],
    ['remaining emergency pause', {
      emergencyPausedAt: START,
    }],
  ])(
    'rejects corrupted review metadata: %s',
    async (_name, patch) => {
      const f = reviewFixture(patch);

      await expect(
        enterFreshSquadFinalReview(f.tx, AUCTION_ID),
      ).rejects.toThrow();

      expect(f.mock.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each([0, 2])(
    'rejects unexpected conditional write count %s',
    async count => {
      const f = fixture();

      f.mock.auction.updateMany
        .mockResolvedValue({ count });

      await expect(
        enterFreshSquadFinalReview(f.tx, AUCTION_ID),
      ).rejects.toThrow();
    },
  );

  it('propagates trusted reader failure without writes', async () => {
    const f = fixture();

    readState.mockRejectedValue(
      new Error('Snapshot verification failed'),
    );

    await expect(
      enterFreshSquadFinalReview(f.tx, AUCTION_ID),
    ).rejects.toThrow('Snapshot verification failed');

    expect(f.mock.auction.updateMany)
      .not.toHaveBeenCalled();
  });
});


import { Prisma as RuntimePrisma }
  from '../../generated/prisma/client.js';

import {
  cancelCompletedSquadsDraft,
} from './fresh-squad-reauction-final-review-prisma.js';

import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

import {
  readLockedCompletedReauctionHistory,
} from './fresh-squad-reauction-history-prisma.js';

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
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  enterLockedReauctionFinalReview,
} from './fresh-squad-reauction-final-review-prisma.js';

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFreshSquadReauctionEligibility: vi.fn(),
}));

const read = vi.mocked(
  readLockedFreshSquadReauctionEligibility,
);

const AUCTION =
  '00000000-0000-4000-8000-000000000001';

const TEAM1 =
  '00000000-0000-4000-8000-000000000002';

const TEAM2 =
  '00000000-0000-4000-8000-000000000003';

const NOW = new Date('2026-12-31T09:00:00.000Z');

function fixture() {
  const auction = {
    id: AUCTION,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: 'ACTIVE',
    phase: 'BIDDING',
    currentSetNumber: 3,
    rulebookId: 'rulebook',
    datasetId: 'dataset',
    configurationLockedAt:
      new Date(NOW.getTime() - 120000),
    queueFinalizedAt:
      new Date(NOW.getTime() - 60000),
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    preparationEndsAt: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
  };

  const persisted = {
    ...auction,
    phase: 'FINAL_REVIEW',
    currentSetNumber: null,
    finalReviewStartedAt: NOW,
    finalReviewEndsAt:
      new Date(NOW.getTime() + 60000),
  };

  const state = {
    auctionId: AUCTION,
    activeState: null,
    totalTeamCount: 2,
    completedTeamCount: 2,
    trustedTeams: [
      { teamId: TEAM1, completed: true },
      { teamId: TEAM2, completed: true },
    ],
  };

  read.mockResolvedValue(
    state as unknown as Awaited<
      ReturnType<typeof readLockedFreshSquadReauctionEligibility>
    >,
  );

  const db = {
    auction: {
      findUnique: vi.fn()
        .mockResolvedValueOnce(auction)
        .mockResolvedValueOnce(persisted),
      updateMany: vi.fn()
        .mockResolvedValue({ count: 1 }),
    },
    reauctionRound: {
      count: vi.fn().mockResolvedValue(0),
    },
    reauctionAttempt: {
      count: vi.fn().mockResolvedValue(0),
    },
    auctionPlayer: {
      count: vi.fn().mockResolvedValue(0),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  return {
    auction, persisted, state, db, tx,
  };
}

describe('Reauction final review transition', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enters review for verified completed squads', async () => {
    const f = fixture();

    const result = await enterLockedReauctionFinalReview(
      f.tx, AUCTION,
    );

    expect(result).toMatchObject({
      auctionId: AUCTION,
      action: 'ENTER_FINAL_REVIEW',
      phase: 'FINAL_REVIEW',
      durationMs: 60000,
      allowNewPlayerActivation: false,
    });

    expect(read).toHaveBeenCalledWith(f.tx, AUCTION);
    expect(f.db.auction.updateMany).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('persists the exact 60-second review window', async () => {
    const f = fixture();

    await enterLockedReauctionFinalReview(f.tx, AUCTION);

    expect(f.db.auction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          phase: 'FINAL_REVIEW',
          currentSetNumber: null,
          finalReviewStartedAt: NOW,
          finalReviewEndsAt:
            new Date(NOW.getTime() + 60000),
        },
      }),
    );
  });

  it('rejects invalid identity before reading', async () => {
    const f = fixture();

    await expect(
      enterLockedReauctionFinalReview(f.tx, 'invalid'),
    ).rejects.toThrow();

    expect(f.db.auction.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['status', 'PAUSED'],
    ['phase', 'SET_PREPARATION'],
    ['mode', 'CUSTOM'],
    ['format', 'OFFICIAL_RETENTION'],
    ['emergencyPausedAt', NOW],
    ['emergencyPauseRemainingMs', 15000],
    ['emergencyPausePhase', 'BIDDING'],
    ['emergencyPausePlayerId', TEAM1],
    ['preparationEndsAt', NOW],
    ['finalReviewStartedAt', NOW],
    ['finalReviewEndsAt', NOW],
    ['configurationLockedAt', null],
    ['queueFinalizedAt', null],
    ['rulebookId', null],
    ['datasetId', null],
    ['id', TEAM1],
  ])('rejects invalid parent field %s', async (key, value) => {
    const f = fixture();

    Object.assign(f.auction, { [key as string]: value });

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow();

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    'reauctionRound',
    'reauctionAttempt',
    'auctionPlayer',
  ] as const)('rejects unresolved %s inventory', async key => {
    const f = fixture();

    f.db[key].count.mockResolvedValue(1);

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow();

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: TEAM1 },
    { activeState: { roundId: TEAM1 } },
    { totalTeamCount: 3 },
    { completedTeamCount: 1 },
    { trustedTeams: [] },
    {
      trustedTeams: [
        { teamId: TEAM1, completed: true },
        { teamId: TEAM2, completed: false },
      ],
    },
    {
      trustedTeams: [
        { teamId: TEAM1, completed: true },
        { teamId: TEAM1, completed: true },
      ],
    },
    {
      trustedTeams: [
        { teamId: TEAM1, completed: true },
        { teamId: 'invalid', completed: true },
      ],
    },
  ])('rejects contradictory verified state %#', async patch => {
    const f = fixture();

    Object.assign(f.state, patch);

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow();

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
  });

  it('propagates authoritative reader rejection', async () => {
    const f = fixture();

    read.mockRejectedValue(new Error('invalid history'));

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow('invalid history');

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects failed compare-and-set', async () => {
    const f = fixture();

    f.db.auction.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow('changed during transition');
  });

  it.each([
    ['phase', 'BIDDING'],
    ['currentSetNumber', 3],
    ['mode', 'CUSTOM'],
    ['format', 'OFFICIAL_RETENTION'],
    ['configurationLockedAt', NOW],
    ['queueFinalizedAt', NOW],
    ['status', 'COMPLETED'],
    ['finalReviewEndsAt', NOW],
    ['finalReviewStartedAt', null],
    ['datasetId', 'different'],
    ['emergencyPausedAt', NOW],
  ])('rejects persisted mismatch %s', async (key, value) => {
    const f = fixture();

    Object.assign(f.persisted, { [key as string]: value });

    await expect(
      enterLockedReauctionFinalReview(f.tx, AUCTION),
    ).rejects.toThrow('persisted transition mismatch');
  });
});


describe('Terminal unstarted reauction lifecycle', () => {
  const ROUND = '00000000-0000-4000-8000-000000000010';
  const ATTEMPT = '00000000-0000-4000-8000-000000000011';
  const PLAYER = '00000000-0000-4000-8000-000000000012';

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function terminalFixture() {
    const f = fixture();

    Object.assign(f.state, { finalizedQueue: [] });

    const round = {
      id: ROUND,
      auctionId: AUCTION,
      roundNumber: 1,
      status: 'FINALIZED',
      createdAt: new Date(NOW.getTime() - 60000),
      finalizedAt: new Date(NOW.getTime() - 30000),
      startedAt: null as Date | null,
      completedAt: null as Date | null,
      updatedAt: NOW,
    };

    const attempt = {
      id: ATTEMPT,
      auctionId: AUCTION,
      roundId: ROUND,
      auctionPlayerId: PLAYER,
      queueOrder: 1,
      status: 'QUEUED',
      basePrice: new RuntimePrisma.Decimal('100.00'),
      createdAt: round.finalizedAt,
      updatedAt: NOW,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
      teamId: null,
      soldPrice: null,
    };

    const roundUpdate = vi.fn().mockResolvedValue({ count: 1 });

    const attemptUpdate = vi.fn().mockResolvedValue({ count: 1 });

    const bidCount = vi.fn().mockResolvedValue(0);

    f.db.auction.findUnique
      .mockReset()
      .mockResolvedValueOnce(f.auction)
      .mockResolvedValueOnce(f.auction)
      .mockResolvedValueOnce(f.persisted);

    Object.assign(f.db.reauctionRound, {
      findMany: vi.fn().mockResolvedValue([round]),
      updateMany: roundUpdate,
    });

    Object.assign(f.db.reauctionAttempt, {
      findMany: vi.fn().mockResolvedValue([attempt]),
      updateMany: attemptUpdate,
    });

    Object.assign(f.db, {
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue(
          [TEAM1, TEAM2].map(id => ({
            id,
            auctionId: AUCTION,
            squadCompletedAt: NOW,
            squadCompletionSource: 'DECLARE',
          })),
        ),
      },
      bid: {
        count: bidCount,
        findMany: vi.fn().mockResolvedValue([]),
      },
    });

    const verify = vi.fn(async () => {});

    const run = () => finishLockedReauctionQueueForReview(
      f.tx,
      {
        auctionId: AUCTION,
        roundId: ROUND,
        allowUnstartedFinalized: true,
      },
      verify,
    );

    return {
      ...f,
      round,
      attempt,
      roundUpdate,
      attemptUpdate,
      bidCount,
      verify,
      run,
    };
  }

  it('completes a finalized queue without activation', async () => {
    const f = terminalFixture();

    await expect(f.run()).resolves.toMatchObject({
      roundCompleted: true,
      notAuctionedAttemptIds: [ATTEMPT],
      nextAttemptId: null,
    });

    expect(f.attemptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'NOT_AUCTIONED' },
      }),
    );

    expect(f.roundUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'FINALIZED',
          startedAt: null,
        }),
        data: { status: 'COMPLETED', completedAt: NOW },
      }),
    );

    expect(f.verify).toHaveBeenCalledTimes(1);
    expect(f.db.auction.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects fabricated activation timestamps', async () => {
    const f = terminalFixture();

    f.round.startedAt = NOW;

    await expect(f.run()).rejects.toThrow();

    expect(f.attemptUpdate).not.toHaveBeenCalled();
    expect(f.roundUpdate).not.toHaveBeenCalled();
  });

  it('rejects bids on unpresented attempts', async () => {
    const f = terminalFixture();

    f.bidCount.mockResolvedValue(1);

    await expect(f.run()).rejects.toThrow();

    expect(f.attemptUpdate).not.toHaveBeenCalled();
    expect(f.roundUpdate).not.toHaveBeenCalled();
  });

  it('rejects progressed finalized attempts', async () => {
    const f = terminalFixture();

    f.attempt.status = 'LIVE';

    await expect(f.run()).rejects.toThrow();

    expect(f.roundUpdate).not.toHaveBeenCalled();
  });

  it('blocks final review after failed reconciliation', async () => {
    const f = terminalFixture();

    f.verify.mockRejectedValueOnce(
      new Error('accounting failure'),
    );

    await expect(f.run()).rejects.toThrow(
      'accounting failure',
    );

    expect(f.db.auction.updateMany).not.toHaveBeenCalled();
  });

  function draftFixture() {
    const f = fixture();

    Object.assign(f.state, { finalizedQueue: [] });

    const draft = {
      id: ROUND,
      auctionId: AUCTION,
      roundNumber: 1,
      status: 'DRAFT',
      finalizedAt: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date(NOW.getTime() - 60000),
    };

    const update = vi.fn().mockResolvedValue({ count: 1 });

    Object.assign(f.db.reauctionRound, {
      findMany: vi.fn().mockResolvedValue([draft]),
      updateMany: update,
      findUnique: vi.fn().mockResolvedValue({
        ...draft,
        status: 'CANCELLED',
        completedAt: NOW,
      }),
    });

    const cancel = () => cancelCompletedSquadsDraft(
      f.tx, AUCTION, ROUND,
    );

    return { ...f, draft, update, cancel };
  }

  it('cancels a pristine draft without activation', async () => {
    const f = draftFixture();

    await f.cancel();

    expect(f.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: 'CANCELLED',
          completedAt: NOW,
        },
      }),
    );
  });

  it('rejects a draft containing attempts', async () => {
    const f = draftFixture();

    f.db.reauctionAttempt.count.mockResolvedValue(1);

    await expect(f.cancel()).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  function historyFixture() {
    const f = terminalFixture();

    f.round.status = 'COMPLETED';
    f.round.completedAt = NOW;
    f.attempt.status = 'NOT_AUCTIONED';

    const input = {
      auctionId: AUCTION,
      originalResults: [{
        auctionPlayerId: PLAYER,
        status: 'UNSOLD' as const,
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        isOverseas: false,
      }],
      teams: [TEAM1, TEAM2].map(teamId => ({
        teamId,
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
        squadCompletedAt: NOW,
      })),
    };

    const recover = () => readLockedCompletedReauctionHistory(
      f.tx, input,
    );

    return { ...f, recover };
  }

  it('recovers omitted attempts without claiming purchases', async () => {
    const f = historyFixture();

    await expect(f.recover()).resolves.toMatchObject({
      completedRoundCount: 1,
      remainingUnsoldPlayerIds: [],
      accounting: [
        expect.objectContaining({
          squadSize: 0,
          spentMinor: 0n,
          remainingMinor: 100000n,
        }),
        expect.objectContaining({
          squadSize: 0,
          spentMinor: 0n,
          remainingMinor: 100000n,
        }),
      ],
    });
  });

  it('rejects presented results in an unstarted round', async () => {
    const f = historyFixture();

    f.attempt.status = 'UNSOLD';

    await expect(f.recover()).rejects.toThrow();
  });
});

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
  enterLockedReauctionFinalReview,
} from './fresh-squad-reauction-final-review-prisma.js';

import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

vi.mock('./fresh-squad-reauction-final-review-prisma.js', () => ({
  enterLockedReauctionFinalReview: vi.fn(),
}));

const enter = vi.mocked(enterLockedReauctionFinalReview);

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const NOW = new Date('2026-12-31T10:00:00.000Z');

function fixture() {
  const auctionId = id(1);
  const roundId = id(2);

  const auction = {
    id: auctionId,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: 'ACTIVE',
    phase: 'BIDDING',
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    preparationEndsAt: null,
  };

  const round = {
    id: roundId,
    auctionId,
    status: 'ACTIVE',
    finalizedAt: new Date(NOW.getTime() - 120000),
    startedAt: new Date(NOW.getTime() - 60000),
    completedAt: null,
  };

  const teams = [3, 4].map(n => ({
    id: id(n),
    auctionId,
    squadCompletedAt: NOW,
    squadCompletionSource: 'DECLARE',
  }));

  const attempts = [5, 6, 7].map((n, index) => ({
    id: id(n),
    auctionId,
    roundId,
    auctionPlayerId: id(n + 10),
    queueOrder: index + 1,
    status: index === 0 ? 'UNSOLD' : 'QUEUED',
    biddingStartedAt: index === 0
      ? new Date(NOW.getTime() - 60000)
      : null,
    biddingEndsAt: index === 0 ? NOW : null,
    completedAt: index === 0 ? NOW : null,
    teamId: null,
    soldPrice: null,
  }));

  const db = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(teams),
    },
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue([round]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    reauctionAttempt: {
      findMany: vi.fn().mockResolvedValue(attempts),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    bid: {
      count: vi.fn().mockResolvedValue(0),
    },
  };

  enter.mockResolvedValue({
    auctionId,
    action: 'ENTER_FINAL_REVIEW',
    phase: 'FINAL_REVIEW',
    durationMs: 60000,
    allowNewPlayerActivation: false,
    finalReviewStartedAt: NOW.toISOString(),
    finalReviewEndsAt:
      new Date(NOW.getTime() + 60000).toISOString(),
  } as Awaited<
    ReturnType<typeof enterLockedReauctionFinalReview>
  >);

  const tx = db as unknown as Prisma.TransactionClient;
  const verifyAccounting = vi.fn(async () => {});

  return {
    auctionId, roundId, auction, round,
    teams, attempts, db, tx, verifyAccounting,
    finish: () => finishLockedReauctionQueueForReview(
      tx, { auctionId, roundId }, verifyAccounting,
    ),
  };
}

describe('Terminal reauction queue transition', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('omits only unpresented attempts and enters review', async () => {
    const f = fixture();

    await expect(f.finish()).resolves.toMatchObject({
      roundCompleted: true,
      notAuctionedAttemptIds: [id(6), id(7)],
      nextAttemptId: null,
      finalReview: {
        action: 'ENTER_FINAL_REVIEW',
      },
    });

    expect(
      f.db.reauctionAttempt.updateMany,
    ).toHaveBeenCalledTimes(2);

    for (
      const [call] of
      f.db.reauctionAttempt.updateMany.mock.calls
    ) {
      expect(call).toMatchObject({
        where: {
          status: 'QUEUED',
          completedAt: null,
          biddingStartedAt: null,
          biddingEndsAt: null,
          teamId: null,
          soldPrice: null,
        },
        data: { status: 'NOT_AUCTIONED' },
      });
    }

    expect(enter).toHaveBeenCalledWith(
      f.tx, f.auctionId,
    );
  });

  it('completes a round without remaining queued attempts', async () => {
    const f = fixture();

    f.attempts.splice(1);

    await expect(f.finish()).resolves.toMatchObject({
      notAuctionedAttemptIds: [],
      roundCompleted: true,
    });

    expect(
      f.db.reauctionAttempt.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects an unresolved live attempt', async () => {
    const f = fixture();

    f.attempts[1].status = 'LIVE';

    await expect(f.finish()).rejects.toThrow();

    expect(
      f.db.reauctionRound.updateMany,
    ).not.toHaveBeenCalled();

    expect(enter).not.toHaveBeenCalled();
  });

  it('rejects incomplete squads', async () => {
    const f = fixture();

    Object.assign(f.teams[1], {
      squadCompletedAt: null,
      squadCompletionSource: null,
    });

    await expect(f.finish()).rejects.toThrow(
      'all squads must be completed',
    );
  });

  it('rejects duplicate teams', async () => {
    const f = fixture();

    f.teams[1].id = f.teams[0].id;

    await expect(f.finish()).rejects.toThrow();
  });

  it('rejects a paused parent', async () => {
    const f = fixture();

    f.auction.status = 'PAUSED';

    await expect(f.finish()).rejects.toThrow();
  });

  it('rejects multiple open rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      f.round, { ...f.round, id: id(99) },
    ]);

    await expect(f.finish()).rejects.toThrow();
  });

  it('rejects a foreign attempt', async () => {
    const f = fixture();

    f.attempts[1].auctionId = id(99);

    await expect(f.finish()).rejects.toThrow();
  });

  it('rejects nonpristine queued attempts', async () => {
    const f = fixture();

    f.attempts[1].completedAt = NOW;

    await expect(f.finish()).rejects.toThrow(
      'queued attempts are not pristine',
    );
  });

  it('rejects bids on unpresented attempts', async () => {
    const f = fixture();

    f.db.bid.count.mockResolvedValue(1);

    await expect(f.finish()).rejects.toThrow(
      'unpresented attempts contain bids',
    );

    expect(
      f.db.reauctionAttempt.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects failed attempt compare-and-set', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.finish()).rejects.toThrow(
      'queued attempt changed',
    );

    expect(enter).not.toHaveBeenCalled();
  });

  it('rejects failed round compare-and-set', async () => {
    const f = fixture();

    f.db.reauctionRound.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.finish()).rejects.toThrow(
      'active round changed',
    );

    expect(enter).not.toHaveBeenCalled();
  });

  it('verifies accounting after round completion and before review', async () => {
    const f = fixture();

    await f.finish();

    expect(f.verifyAccounting).toHaveBeenCalledTimes(1);

    expect(
      f.db.reauctionRound.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.verifyAccounting.mock.invocationCallOrder[0],
    );

    expect(
      f.verifyAccounting.mock.invocationCallOrder[0],
    ).toBeLessThan(
      enter.mock.invocationCallOrder[0],
    );
  });

  it('rejects accounting failure before entering review', async () => {
    const f = fixture();

    f.verifyAccounting.mockRejectedValue(
      new Error('purse reconciliation failed'),
    );

    await expect(f.finish()).rejects.toThrow(
      'purse reconciliation failed',
    );

    expect(enter).not.toHaveBeenCalled();
  });

  it('does not verify accounting after failed round update', async () => {
    const f = fixture();

    f.db.reauctionRound.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.finish()).rejects.toThrow();

    expect(f.verifyAccounting).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
  });

  it('propagates final review verification failure', async () => {
    const f = fixture();

    enter.mockRejectedValue(
      new Error('invalid reconstructed accounting'),
    );

    await expect(f.finish()).rejects.toThrow(
      'invalid reconstructed accounting',
    );
  });
});

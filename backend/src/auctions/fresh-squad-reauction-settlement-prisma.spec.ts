import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

vi.mock('./fresh-squad-reauction-terminal-queue-prisma.js', () => ({
  finishLockedReauctionQueueForReview: vi.fn(),
}));

const finishTerminalQueue = vi.mocked(
  finishLockedReauctionQueueForReview,
);

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  settleLockedFreshSquadReauctionAttempt,
} from './fresh-squad-reauction-settlement-prisma.js';

const mocks = vi.hoisted(() => ({
  eligibility: vi.fn(),
}));

vi.mock(
  './fresh-squad-reauction-eligibility-prisma.js',
  () => ({
    readLockedFreshSquadReauctionEligibility:
      mocks.eligibility,
  }),
);

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture(sold = true, hasNext = true) {
  const now = Date.now();

  const input = {
    auctionId: id(100),
    roundId: id(200),
    attemptId: id(300),
  };

  const deadline = new Date(now - 1000);

  const round = {
    id: input.roundId,
    auctionId: input.auctionId,
    status: 'ACTIVE',
    finalizedAt: new Date(now - 40000),
    startedAt: new Date(now - 31000),
    completedAt: null,
  };

  const live = {
    id: input.attemptId,
    auctionId: input.auctionId,
    roundId: input.roundId,
    auctionPlayerId: id(1),
    queueOrder: 1,
    status: 'LIVE',
    basePrice: new Prisma.Decimal('100.00'),
    teamId: null,
    soldPrice: null,
    biddingStartedAt: round.startedAt,
    biddingEndsAt: deadline,
    completedAt: null,
  };

  const next = {
    id: id(301),
    auctionId: input.auctionId,
    roundId: input.roundId,
    auctionPlayerId: id(2),
    queueOrder: 2,
    status: 'QUEUED',
    basePrice: new Prisma.Decimal('100.00'),
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
  };

  const winner = {
    teamId: id(10),
    completed: false,
    remainingPurse: '1000.00',
    currentSquadSize: 0,
    currentOverseasPlayers: 0,
  };

  const other = {
    ...winner,
    teamId: id(11),
  };

  const activeState = {
    auctionId: input.auctionId,
    roundId: input.roundId,
    liveAttemptId: input.attemptId,
    auctionPlayerId: live.auctionPlayerId,
    expired: true,
    leadingTeamId: sold ? winner.teamId : null,
    highestBid: sold ? '150.00' : null,
    queue: {
      basePrice: '100.00',
      biddingEndsAtMs: deadline.getTime(),
    },
    bids: {
      leadingBidId: sold ? id(400) : null,
      leadingTeamId: sold ? winner.teamId : null,
      highestBid: sold ? '150.00' : null,
      highestBidMinor: sold ? 15000n : null,
      validBidCount: sold ? 1 : 0,
    },
  };

  const state = {
    auctionId: input.auctionId,
    activeState,
    rules: {
      currency: 'INR',
      teamPurse: 100000n,
      minimumSquadSize: 2,
      maximumSquadSize: 4,
      maximumOverseasPlayers: 1,
    },
    minimumPlayerPrice: '100.00',
    trustedTeams: [winner, other],
    verifiedCandidates: [{
      auctionPlayerId: live.auctionPlayerId,
      basePrice: '100.00',
      isOverseas: false,
    }],
  };

  const after: {
    auctionId: typeof state.auctionId;
    activeState: typeof activeState | null;
    rules: typeof state.rules;
    minimumPlayerPrice: typeof state.minimumPlayerPrice;
    trustedTeams: typeof state.trustedTeams;
    verifiedCandidates: typeof state.verifiedCandidates;
  } = {
    ...state,
    trustedTeams: structuredClone(state.trustedTeams),
    activeState: hasNext
      ? {
          ...activeState,
          queue: { ...activeState.queue },
          liveAttemptId: next.id,
          auctionPlayerId: next.auctionPlayerId,
          leadingTeamId: null,
          highestBid: null,
          expired: false,
        }
      : null,
  };

  mocks.eligibility
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce(after);

  const db = {
    reauctionRound: {
      findFirst: vi.fn().mockResolvedValue(round),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    reauctionAttempt: {
      findMany: vi.fn().mockResolvedValue(
        hasNext ? [live, next] : [live],
      ),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    auctionPlayer: {
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  };

  db.auctionTeam.updateMany.mockImplementation(
    async (args?: any) => {
      const index = state.trustedTeams.findIndex(
        team => team.teamId === args.where.id,
      );

      if (index >= 0) {
        const before = state.trustedTeams[index];

        after.trustedTeams[index] = {
          ...before,
          remainingPurse: args.data.remainingPurse,
          currentSquadSize: before.currentSquadSize + 1,
          currentOverseasPlayers:
            before.currentOverseasPlayers +
            (state.verifiedCandidates[0].isOverseas ? 1 : 0),
          completed:
            args.data.squadCompletionSource === 'AUTO_MAXIMUM',
        };
      }

      return { count: 1 };
    },
  );

  db.reauctionAttempt.updateMany.mockImplementation(
    async (args?: any) => {
      if (
        args.data.status === 'LIVE' &&
        after.activeState
      ) {
        after.activeState.queue.biddingEndsAtMs =
          args.data.biddingEndsAt.getTime();
      }

      return { count: 1 };
    },
  );

  const settle = () =>
    settleLockedFreshSquadReauctionAttempt(
      db as unknown as Prisma.TransactionClient,
      input,
    );

  return {
    input, round, live, next,
    winner, other, activeState,
    state, after, db, settle,
  };
}

describe('reauction settlement transaction', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('settles SOLD and deducts the exact purse', async () => {
    const f = fixture();

    const result = await f.settle();

    expect(result).toMatchObject({
      status: 'SOLD',
      soldPrice: '150.00',
      teamId: f.winner.teamId,
      winningBidId: id(400),
    });

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: f.winner.teamId,
          remainingPurse: '1000.00',
          squadCompletedAt: null,
        }),
        data: {
          remainingPurse: '850.00',
        },
      });
  });

  it('settles UNSOLD without deducting a purse', async () => {
    const f = fixture(false);

    expect(await f.settle()).toMatchObject({
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
      winningBidId: null,
    });

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('preserves the original auction result', async () => {
    const f = fixture();

    await f.settle();

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.auctionPlayer.update)
      .not.toHaveBeenCalled();
  });

  it('persists the exact terminal attempt identity', async () => {
    const f = fixture();

    await f.settle();

    expect(f.db.reauctionAttempt.updateMany)
      .toHaveBeenNthCalledWith(1, {
        where: expect.objectContaining({
          id: f.live.id,
          auctionId: f.input.auctionId,
          roundId: f.input.roundId,
          status: 'LIVE',
          biddingEndsAt: f.live.biddingEndsAt,
        }),
        data: expect.objectContaining({
          status: 'SOLD',
          soldPrice: '150.00',
          teamId: f.winner.teamId,
        }),
      });
  });

  it('activates the next attempt for exactly 15 seconds', async () => {
    const f = fixture();

    const result = await f.settle();

    expect(result.nextAttemptId).toBe(f.next.id);

    const update =
      f.db.reauctionAttempt.updateMany.mock.calls[1][0];

    expect(update.where.id).toBe(f.next.id);
    expect(update.data.status).toBe('LIVE');

    expect(
      update.data.biddingEndsAt.getTime() -
      update.data.biddingStartedAt.getTime(),
    ).toBe(15000);
  });

  it('completes a round after its last SOLD attempt', async () => {
    const f = fixture(true, false);

    expect(await f.settle()).toMatchObject({
      roundCompleted: true,
      nextAttemptId: null,
      status: 'SOLD',
    });

    expect(f.db.reauctionRound.updateMany)
      .toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: f.input.roundId,
          status: 'ACTIVE',
          completedAt: null,
        }),
        data: expect.objectContaining({
          status: 'COMPLETED',
        }),
      });
  });

  it('completes a round after its last UNSOLD attempt', async () => {
    const f = fixture(false, false);

    expect(await f.settle()).toMatchObject({
      roundCompleted: true,
      status: 'UNSOLD',
    });

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('automatically completes a team at maximum size', async () => {
    const f = fixture();

    f.winner.currentSquadSize = 3;

    expect(await f.settle()).toMatchObject({
      autoCompletedTeam: true,
    });

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledWith({
        where: expect.any(Object),
        data: expect.objectContaining({
          remainingPurse: '850.00',
          squadCompletedAt: expect.any(Date),
          squadCompletionSource: 'AUTO_MAXIMUM',
        }),
      });
  });

  

  it('rejects an invalid settlement identity', async () => {
    const f = fixture();

    f.input.attemptId = 'invalid';

    await expect(f.settle()).rejects.toThrow();

    expect(mocks.eligibility)
      .not.toHaveBeenCalled();
  });

  it('rejects settlement before expiry', async () => {
    const f = fixture();

    f.activeState.expired = false;

    await expect(f.settle()).rejects.toThrow();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a missing active round', async () => {
    const f = fixture();

    f.db.reauctionRound.findFirst
      .mockResolvedValue(null);

    await expect(f.settle()).rejects.toThrow();

    expect(f.db.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a duplicate live attempt', async () => {
    const f = fixture();

    f.db.reauctionAttempt.findMany
      .mockResolvedValue([f.live, f.live]);

    await expect(f.settle()).rejects.toThrow();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a changed live deadline', async () => {
    const f = fixture();

    f.live.biddingEndsAt = new Date(
      f.live.biddingEndsAt.getTime() + 1,
    );

    await expect(f.settle()).rejects.toThrow();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a failed purse compare-and-set', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(f.settle()).rejects.toThrow(
      'winning team purse changed',
    );

    expect(f.db.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();
  });

  it('propagates a failed settlement compare-and-set', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.settle()).rejects.toThrow(
      'attempt settlement compare-and-set failed',
    );
  });

  it('propagates a failed next-attempt activation', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.settle()).rejects.toThrow(
      'next attempt activation failed',
    );
  });

  it('propagates a failed round completion', async () => {
    const f = fixture(true, false);

    f.db.reauctionRound.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(f.settle()).rejects.toThrow(
      'round completion failed',
    );
  });

  it('rejects a mismatched post-settlement live state', async () => {
    const f = fixture();

    f.after.activeState!.liveAttemptId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'post-settlement live state mismatch',
    );
  });

  it('rejects a completed round with an active snapshot', async () => {
    const f = fixture(true, false);

    f.after.activeState = f.activeState;

    await expect(f.settle()).rejects.toThrow(
      'post-settlement round state mismatch',
    );
  });

  it('propagates authoritative reconciliation failure', async () => {
    const f = fixture();

    mocks.eligibility
      .mockReset()
      .mockResolvedValueOnce(f.state)
      .mockRejectedValueOnce(
        new Error('reconciliation failed'),
      );

    await expect(f.settle()).rejects.toThrow(
      'reconciliation failed',
    );
  });

  it('returns an immutable settlement result', async () => {
    const f = fixture();

    expect(Object.isFrozen(await f.settle()))
      .toBe(true);
  });
});


describe('paused reauction settlement execution safeguards', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    'paused auction',
    'inconsistent emergency pause metadata',
    'expired historical deadline while paused',
  ])('blocks settlement and progression for %s', async reason => {
    const f = fixture();

    mocks.eligibility.mockReset();

    mocks.eligibility.mockRejectedValue(
      new Error(`Eligibility rejected: ${reason}`),
    );

    await expect(f.settle())
      .rejects.toThrow(`Eligibility rejected: ${reason}`);

    expect(mocks.eligibility).toHaveBeenCalledTimes(1);

    expect(f.db.reauctionRound.findFirst)
      .not.toHaveBeenCalled();

    expect(f.db.reauctionAttempt.findMany)
      .not.toHaveBeenCalled();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.reauctionRound.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.auctionPlayer.update)
      .not.toHaveBeenCalled();
  });
});


describe('Reauction settlement completion integrity', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('rejects a foreign active round', async () => {
    const f = fixture();
    f.round.auctionId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'active round unavailable',
    );

    expect(f.db.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a foreign attempt in the finalized queue', async () => {
    const f = fixture();
    f.next.roundId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'foreign attempt',
    );

    expect(f.db.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('verifies the combined squad after automatic completion', async () => {
    const f = fixture();
    f.winner.currentSquadSize = 3;

    const result = await f.settle();

    expect(result.autoCompletedTeam).toBe(true);
    expect(f.after.trustedTeams[0]).toMatchObject({
      currentSquadSize: 4,
      completed: true,
      remainingPurse: '850.00',
    });
  });

  it('rejects a missing reconstructed purchase', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany.mockResolvedValueOnce({
      count: 1,
    });

    await expect(f.settle()).rejects.toThrow(
      'post-settlement team accounting mismatch',
    );
  });

  it('rejects an unrelated team purse change', async () => {
    const f = fixture();
    f.after.trustedTeams[1].remainingPurse = '900.00';

    await expect(f.settle()).rejects.toThrow(
      'post-settlement team accounting mismatch',
    );
  });

  it('rejects an unexpected team completion', async () => {
    const f = fixture();
    f.after.trustedTeams[1].completed = true;

    await expect(f.settle()).rejects.toThrow(
      'post-settlement team count mismatch',
    );
  });

  it('rejects a changed team identity', async () => {
    const f = fixture();
    f.after.trustedTeams[1].teamId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'post-settlement team identity mismatch',
    );
  });

  it('rejects a foreign next round', async () => {
    const f = fixture();
    f.after.activeState!.roundId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'post-settlement live state mismatch',
    );
  });

  it('rejects a foreign next player', async () => {
    const f = fixture();
    f.after.activeState!.auctionPlayerId = id(999);

    await expect(f.settle()).rejects.toThrow(
      'post-settlement live state mismatch',
    );
  });

  it('rejects an incorrect next deadline', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });

    await expect(f.settle()).rejects.toThrow(
      'post-settlement live state mismatch',
    );
  });

  it('rejects an expired newly activated attempt', async () => {
    const f = fixture();
    f.after.activeState!.expired = true;

    await expect(f.settle()).rejects.toThrow(
      'post-settlement live state mismatch',
    );
  });

  it('preserves unrelated teams after an UNSOLD result', async () => {
    const f = fixture(false);

    await f.settle();

    expect(f.after.trustedTeams).toEqual(
      f.state.trustedTeams,
    );
  });

  it('verifies purchase accounting at round completion', async () => {
    const f = fixture(true, false);

    await expect(f.settle()).resolves.toMatchObject({
      roundCompleted: true,
      nextAttemptId: null,
    });

    expect(f.after.trustedTeams[0]).toMatchObject({
      remainingPurse: '850.00',
      currentSquadSize: 1,
    });
  });

  function finalTeamFixture(sold = true, hasNext = true) {
    const f = fixture(sold, hasNext);

    f.winner.currentSquadSize = sold ? 3 : 2;
    f.winner.completed = !sold;
    f.other.completed = true;
    f.other.currentSquadSize = 2;

    f.after.trustedTeams = structuredClone(
      f.state.trustedTeams,
    );
    f.after.activeState = null;

    finishTerminalQueue.mockImplementation(
      async (_tx, _input, verifyAccounting) => {
        await verifyAccounting();

        return {
          auctionId: f.input.auctionId,
          roundId: f.input.roundId,
          roundCompleted: true,
          nextAttemptId: null,
        } as Awaited<
          ReturnType<typeof finishTerminalQueue>
        >;
      },
    );

    return f;
  }

  it('rejects final-team settlement when terminal accounting cannot be verified', async () => {
    const f = finalTeamFixture();

    const accountingFailure = new Error(
      'Terminal accounting verification failed',
    );

    finishTerminalQueue.mockImplementationOnce(
      async (_tx, _input, verifyAccounting) => {
        f.after.trustedTeams[1].remainingPurse = '1.00';

        try {
          await verifyAccounting();
        } catch {
          throw accountingFailure;
        }

        throw new Error(
          'Terminal accounting unexpectedly accepted corruption',
        );
      },
    );

    await expect(f.settle()).rejects.toBe(
      accountingFailure,
    );

    expect(finishTerminalQueue).toHaveBeenCalledTimes(1);

    expect(f.db.reauctionAttempt.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(f.db.reauctionRound.updateMany)
      .not.toHaveBeenCalled();
  });


  it('settles the final maximum purchase without activating another attempt', async () => {
    const f = finalTeamFixture();

    await expect(f.settle()).resolves.toMatchObject({
      status: 'SOLD',
      autoCompletedTeam: true,
      roundCompleted: true,
      nextAttemptId: null,
      nextBiddingEndsAt: null,
    });

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(f.db.reauctionAttempt.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(finishTerminalQueue).toHaveBeenCalledWith(
      f.db,
      {
        auctionId: f.input.auctionId,
        roundId: f.input.roundId,
      },
      expect.any(Function),
    );

    expect(f.after.trustedTeams[0]).toMatchObject({
      completed: true,
      currentSquadSize: 4,
      remainingPurse: '850.00',
    });
  });

  it('enters the terminal transition after the final queued purchase', async () => {
    const f = finalTeamFixture(true, false);

    await expect(f.settle()).resolves.toMatchObject({
      roundCompleted: true,
      nextAttemptId: null,
    });

    expect(finishTerminalQueue).toHaveBeenCalledTimes(1);
  });

  it('settles an outstanding unsold attempt after all owners complete', async () => {
    const f = finalTeamFixture(false);

    await expect(f.settle()).resolves.toMatchObject({
      status: 'UNSOLD',
      roundCompleted: true,
      nextAttemptId: null,
    });

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();

    expect(finishTerminalQueue).toHaveBeenCalledTimes(1);
  });

  it('rejects failed terminal accounting', async () => {
    const f = finalTeamFixture();

    f.after.trustedTeams[1].remainingPurse = '1.00';

    await expect(f.settle()).rejects.toThrow();

    expect(finishTerminalQueue).toHaveBeenCalledTimes(1);
  });

  it('propagates terminal transition failure', async () => {
    const f = finalTeamFixture();

    finishTerminalQueue.mockRejectedValueOnce(
      new Error('terminal transition failed'),
    );

    await expect(f.settle()).rejects.toThrow(
      'terminal transition failed',
    );
  });
});

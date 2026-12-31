
import {
  cancelCompletedSquadsDraft,
} from './fresh-squad-reauction-final-review-prisma.js';

import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

vi.mock('./fresh-squad-reauction-terminal-queue-prisma.js', () => ({
  finishLockedReauctionQueueForReview: vi.fn(),
}));

const cancelDraft = vi.mocked(cancelCompletedSquadsDraft);

const finishQueue = vi.mocked(finishLockedReauctionQueueForReview);

import {
  enterLockedReauctionFinalReview,
} from './fresh-squad-reauction-final-review-prisma.js';

vi.mock('./fresh-squad-reauction-final-review-prisma.js', () => ({
  cancelCompletedSquadsDraft: vi.fn(),
  enterLockedReauctionFinalReview: vi.fn(),
}));

const enterReview = vi.mocked(
  enterLockedReauctionFinalReview,
);

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  declareAuthorizedReauctionSquadComplete,
} from './fresh-squad-reauction-declaration-prisma.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFreshSquadReauctionEligibility: vi.fn(),
}));

const authorize = vi.mocked(authorizeAuctionTransaction);
const eligibility = vi.mocked(
  readLockedFreshSquadReauctionEligibility,
);

type State = Awaited<
  ReturnType<typeof readLockedFreshSquadReauctionEligibility>
>;

type Args = Parameters<
  typeof declareAuthorizedReauctionSquadComplete
>;

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const auctionId = id(100);
const teamId = id(10);
const userId = id(20);
const sessionId = id(30);
const roundId = id(40);

function fixture() {
  const authenticated = {
    identity: {
      userId,
      sessionId,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    },
  };

  const actor = {
    auctionId,
    teamId,
    userId,
    sessionId,
    permission: 'BID',
    emailVerified: true,
    sessionExpiresAt: Date.now() + 3600000,
  };

  const raw = {
    auctionId,
    totalTeamCount: 2,
    completedTeamCount: 0,
    rules: {
      minimumSquadSize: 2,
      maximumSquadSize: 4,
      maximumOverseasPlayers: 2,
    },
    activeState: null as null | {
      auctionId: string;
      roundId: string;
      liveAttemptId: string;
      auctionPlayerId: string;
      expired: boolean;
      leadingTeamId: string | null;
      highestBid: string | null;
    },
    trustedTeams: [
      {
        teamId,
        completed: false,
        currentSquadSize: 2,
        currentOverseasPlayers: 1,
        remainingPurse: '500.00',
      },
      {
        teamId: id(11),
        completed: false,
        currentSquadSize: 2,
        currentOverseasPlayers: 0,
        remainingPurse: '600.00',
      },
    ],
  };

  const owner = {
    id: teamId,
    auctionId,
    ownerUserId: userId,
    squadCompletedAt: null as Date | null,
    squadCompletionSource: null as string | null,
  };

  const rounds: {
    id: string;
    auctionId: string;
    status: string;
  }[] = [];

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    reauctionRound: {
      findMany: vi.fn(async () => rounds),
    },
    auctionTeam: {
      findFirst: vi.fn(async () => owner),
      updateMany: vi.fn(async (_args: unknown) => {
        raw.trustedTeams[0].completed = true;
        raw.completedTeamCount++;
        return { count: 1 };
      }),
    },
  };

  const transaction = vi.fn(
    async (fn: (value: typeof tx) => Promise<unknown>) =>
      fn(tx),
  );

  authorize.mockImplementation(async () =>
    actor as unknown as Awaited<
      ReturnType<typeof authorizeAuctionTransaction>
    >,
  );

  eligibility.mockImplementation(async () =>
    structuredClone(raw) as unknown as State,
  );

  function active(leader: string | null = null) {
    rounds.push({
      id: roundId,
      auctionId,
      status: 'ACTIVE',
    });

    raw.activeState = {
      auctionId,
      roundId,
      liveAttemptId: id(41),
      auctionPlayerId: id(42),
      expired: false,
      leadingTeamId: leader,
      highestBid: leader === null ? null : '100.00',
    };
  }

  const declare = (
    request = { auctionId, teamId },
  ) => declareAuthorizedReauctionSquadComplete(
    { $transaction: transaction } as unknown as Args[0],
    authenticated as unknown as Args[1],
    request,
  );

  return {
    authenticated,
    actor,
    raw,
    owner,
    rounds,
    tx,
    transaction,
    active,
    declare,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Owner-authorized reauction squad declaration', () => {
  it('persists a verified declaration between rounds', async () => {
    const f = fixture();

    await expect(f.declare()).resolves.toMatchObject({
      auctionId,
      teamId,
      squadCompleted: true,
      squadCompletionSource: 'DECLARE',
      squadSize: 2,
      overseasCount: 1,
    });

    expect(eligibility).toHaveBeenCalledTimes(2);
    expect(f.tx.auctionTeam.updateMany).toHaveBeenCalledTimes(1);
  });

  it('uses the same locked transaction for authorization and verification', async () => {
    const f = fixture();
    await f.declare();

    expect(authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      { auctionId, teamId, permission: 'BID' },
    );

    expect(eligibility).toHaveBeenCalledWith(
      f.tx, auctionId, undefined, undefined,
    );

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('binds completion to the verified purse and owner', async () => {
    const f = fixture();
    await f.declare();

    expect(f.tx.auctionTeam.updateMany).toHaveBeenCalledWith({
      where: {
        id: teamId,
        auctionId,
        ownerUserId: userId,
        squadCompletedAt: null,
        squadCompletionSource: null,
        remainingPurse: '500.00',
      },
      data: {
        squadCompletedAt: expect.any(Date),
        squadCompletionSource: 'DECLARE',
      },
    });
  });

  it('allows a non-leading team to declare during reauction', async () => {
    const f = fixture();
    f.active(id(11));

    await expect(f.declare()).resolves.toMatchObject({
      squadCompleted: true,
    });

    expect(eligibility).toHaveBeenCalledWith(
      f.tx, auctionId, undefined, roundId,
    );
  });

  it('rejects an unresolved leading bid', async () => {
    const f = fixture();
    f.active(teamId);

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an expired but unsettled leading bid', async () => {
    const f = fixture();
    f.active(teamId);
    f.raw.activeState!.expired = true;

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a squad below minimum', async () => {
    const f = fixture();
    f.raw.trustedTeams[0].currentSquadSize = 1;

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects malformed request identities before opening a transaction', async () => {
    const f = fixture();

    await expect(f.declare({
      auctionId: 'invalid',
      teamId,
    })).rejects.toThrow();

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects unauthorized users', async () => {
    const f = fixture();
    authorize.mockRejectedValueOnce(new Error('Denied'));

    await expect(f.declare()).rejects.toThrow('Denied');
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects a non-owner permission', async () => {
    const f = fixture();
    f.actor.permission = 'WATCH';

    await expect(f.declare()).rejects.toThrow();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects a foreign auction authority', async () => {
    const f = fixture();
    f.actor.auctionId = id(999);

    await expect(f.declare()).rejects.toThrow();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects a foreign team authority', async () => {
    const f = fixture();
    f.actor.teamId = id(999);

    await expect(f.declare()).rejects.toThrow();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects expired authorization', async () => {
    const f = fixture();
    f.actor.sessionExpiresAt = Date.now() - 1;

    await expect(f.declare()).rejects.toThrow();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects an owner mismatch', async () => {
    const f = fixture();
    f.owner.ownerUserId = id(999);

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects persisted completion', async () => {
    const f = fixture();
    f.owner.squadCompletedAt = new Date();

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it.each(['DRAFT', 'FINALIZED'])(
    'allows eligible non-final-team declarations during %s',
    async status => {
      const f = fixture();

      f.rounds.push({ id: roundId, auctionId, status });

      if (status === 'FINALIZED') {
        Object.assign(f.raw, {
          finalizedQueue: [{
            auctionPlayerId: id(42),
            queueOrder: 1,
          }],
        });
      }

      await expect(f.declare()).resolves.toMatchObject({
        squadCompleted: true,
      });

      expect(eligibility).toHaveBeenCalledTimes(2);

      expect(eligibility).toHaveBeenCalledWith(
        f.tx,
        auctionId,
        status === 'FINALIZED' ? roundId : undefined,
        undefined,
      );

      expect(f.tx.auctionTeam.updateMany)
        .toHaveBeenCalledTimes(1);

      expect(enterReview).not.toHaveBeenCalled();
    },
  );

  
it('cancels the final draft before entering review', async () => {
    const f = finalOwnerFixture();

    f.rounds.push({
      id: roundId,
      auctionId,
      status: 'DRAFT',
    });

    cancelDraft.mockResolvedValueOnce(
      undefined as unknown as Awaited<ReturnType<typeof cancelDraft>>,
    );

    await expect(f.declare()).resolves.toMatchObject({
      squadCompleted: true,
    });

    expect(cancelDraft).toHaveBeenCalledWith(
      f.tx, auctionId, roundId,
    );

    expect(enterReview).toHaveBeenCalledWith(f.tx, auctionId);

    expect(cancelDraft.mock.invocationCallOrder[0])
      .toBeLessThan(enterReview.mock.invocationCallOrder[0]);

    expect(finishQueue).not.toHaveBeenCalled();
  });

  it('propagates draft termination failure', async () => {
    const f = finalOwnerFixture();

    f.rounds.push({
      id: roundId, auctionId, status: 'DRAFT',
    });

    cancelDraft.mockRejectedValueOnce(
      new Error('draft termination failed'),
    );

    await expect(f.declare()).rejects.toThrow(
      'draft termination failed',
    );

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects authority expiry during draft termination', async () => {
    const f = finalOwnerFixture();

    f.rounds.push({
      id: roundId, auctionId, status: 'DRAFT',
    });

    cancelDraft.mockImplementationOnce(async () => {
      f.actor.sessionExpiresAt = Date.now() - 1;

      return undefined as unknown as Awaited<
        ReturnType<typeof cancelDraft>
      >;
    });

    await expect(f.declare()).rejects.toThrow();
    expect(enterReview).not.toHaveBeenCalled();
  });

  it('terminates a finalized queue without activation', async () => {
    const f = finalOwnerFixture();

    f.rounds.push({
      id: roundId, auctionId, status: 'FINALIZED',
    });

    Object.assign(f.raw, {
      finalizedQueue: [{
        id: id(41),
        auctionPlayerId: id(42),
        queueOrder: 1,
        status: 'QUEUED',
        basePrice: '100.00',
      }],
    });

    finishQueue.mockImplementationOnce(
      async (_tx, _input, verifyAccounting) => {
        f.rounds.length = 0;
        Object.assign(f.raw, { finalizedQueue: [] });

        await verifyAccounting();

        return {} as Awaited<ReturnType<typeof finishQueue>>;
      },
    );

    await expect(f.declare()).resolves.toMatchObject({
      squadCompleted: true,
    });

    expect(finishQueue).toHaveBeenCalledWith(
      f.tx,
      { auctionId, roundId, allowUnstartedFinalized: true },
      expect.any(Function),
    );

    expect(cancelDraft).not.toHaveBeenCalled();
    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects altered accounting after queue termination', async () => {
    const f = finalOwnerFixture();

    f.rounds.push({
      id: roundId, auctionId, status: 'FINALIZED',
    });

    Object.assign(f.raw, {
      finalizedQueue: [{
        id: id(41),
        auctionPlayerId: id(42),
        queueOrder: 1,
        status: 'QUEUED',
        basePrice: '100.00',
      }],
    });

    finishQueue.mockImplementationOnce(
      async (_tx, _input, verifyAccounting) => {
        Object.assign(f.raw, { finalizedQueue: [] });
        f.raw.trustedTeams[1].remainingPurse = '1.00';

        await verifyAccounting();

        return {} as Awaited<ReturnType<typeof finishQueue>>;
      },
    );

    await expect(f.declare()).rejects.toThrow(
      'Terminal reauction accounting mismatch',
    );
  });


  it('rejects a changed open round after declaration', async () => {
    const f = fixture();

    f.rounds.push({
      id: roundId,
      auctionId,
      status: 'DRAFT',
    });

    f.tx.reauctionRound.findMany.mockResolvedValueOnce([
      { id: roundId, auctionId, status: 'DRAFT' },
    ]);

    f.tx.reauctionRound.findMany.mockResolvedValueOnce([
      { id: roundId, auctionId, status: 'FINALIZED' },
    ]);

    await expect(f.declare()).rejects.toThrow(
      'Open reauction round changed',
    );

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects a changed finalized queue after declaration', async () => {
    const f = fixture();

    f.rounds.push({
      id: roundId,
      auctionId,
      status: 'FINALIZED',
    });

    Object.assign(f.raw, {
      finalizedQueue: [{
        auctionPlayerId: id(42),
        queueOrder: 1,
      }],
    });

    f.tx.auctionTeam.updateMany.mockImplementationOnce(
      async () => {
        f.raw.trustedTeams[0].completed = true;
        f.raw.completedTeamCount++;

        Object.assign(f.raw, {
          finalizedQueue: [{
            auctionPlayerId: id(999),
            queueOrder: 1,
          }],
        });

        return { count: 1 };
      },
    );

    await expect(f.declare()).rejects.toThrow(
      'Finalized reauction queue changed',
    );

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects a missing finalized queue', async () => {
    const f = fixture();

    f.rounds.push({
      id: roundId,
      auctionId,
      status: 'FINALIZED',
    });

    Object.assign(f.raw, { finalizedQueue: [] });

    await expect(f.declare()).rejects.toThrow(
      'Finalized reauction queue changed',
    );

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects multiple open rounds', async () => {
    const f = fixture();
    f.active();
    f.rounds.push({
      id: id(999),
      auctionId,
      status: 'ACTIVE',
    });

    await expect(f.declare()).rejects.toThrow();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects an active-round identity mismatch', async () => {
    const f = fixture();
    f.active();
    f.raw.activeState!.roundId = id(999);

    await expect(f.declare()).rejects.toThrow();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  function finalOwnerFixture() {
    const f = fixture();

    f.raw.trustedTeams[1].completed = true;
    f.raw.completedTeamCount = 1;

    enterReview.mockResolvedValue({
      auctionId,
      action: 'ENTER_FINAL_REVIEW',
      phase: 'FINAL_REVIEW',
    } as Awaited<ReturnType<typeof enterReview>>);

    return f;
  }

  it('enters final review when the last owner declares between rounds', async () => {
    const f = finalOwnerFixture();

    await expect(f.declare()).resolves.toMatchObject({
      squadCompleted: true,
      squadCompletionSource: 'DECLARE',
    });

    expect(f.tx.auctionTeam.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(enterReview).toHaveBeenCalledWith(
      f.tx, auctionId,
    );

    expect(
      eligibility.mock.invocationCallOrder[1],
    ).toBeLessThan(
      enterReview.mock.invocationCallOrder[0],
    );
  });

  it('awaits the outstanding live attempt after the final declaration', async () => {
    const f = finalOwnerFixture();

    f.active();

    await expect(f.declare()).resolves.toMatchObject({
      squadCompleted: true,
    });

    expect(f.raw.completedTeamCount).toBe(2);
    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects final declaration with an unresolved leading bid', async () => {
    const f = finalOwnerFixture();

    f.active(teamId);

    await expect(f.declare()).rejects.toThrow();

    expect(f.tx.auctionTeam.updateMany)
      .not.toHaveBeenCalled();

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('propagates final review failure inside the declaration transaction', async () => {
    const f = finalOwnerFixture();

    enterReview.mockRejectedValueOnce(
      new Error('review verification failed'),
    );

    await expect(f.declare()).rejects.toThrow(
      'review verification failed',
    );
  });

  it('rejects a changed outstanding attempt after final declaration', async () => {
    const f = finalOwnerFixture();

    f.active();

    f.tx.auctionTeam.updateMany.mockImplementationOnce(
      async () => {
        f.raw.trustedTeams[0].completed = true;
        f.raw.completedTeamCount++;
        f.raw.activeState!.liveAttemptId = id(999);
        return { count: 1 };
      },
    );

    await expect(f.declare()).rejects.toThrow(
      'outstanding settlement mismatch',
    );

    expect(enterReview).not.toHaveBeenCalled();
  });

  it('rejects a concurrent completion update', async () => {
    const f = fixture();

    f.tx.auctionTeam.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(f.declare()).rejects.toThrow(
      'state changed',
    );
  });

  it('rejects failed post-write reconstruction', async () => {
    const f = fixture();

    f.tx.auctionTeam.updateMany.mockResolvedValueOnce({
      count: 1,
    });

    await expect(f.declare()).rejects.toThrow(
      'verification failed',
    );
  });

  it('rejects changed purse during post-write reconstruction', async () => {
    const f = fixture();

    f.tx.auctionTeam.updateMany.mockImplementationOnce(
      async () => {
        f.raw.trustedTeams[0].completed = true;
        f.raw.completedTeamCount++;
        f.raw.trustedTeams[0].remainingPurse = '400.00';
        return { count: 1 };
      },
    );

    await expect(f.declare()).rejects.toThrow(
      'verification failed',
    );
  });

  it('rejects authority expiry after persistence', async () => {
    const f = fixture();

    f.tx.auctionTeam.updateMany.mockImplementationOnce(
      async () => {
        f.raw.trustedTeams[0].completed = true;
        f.raw.completedTeamCount++;
        f.actor.sessionExpiresAt = Date.now() - 1;
        return { count: 1 };
      },
    );

    await expect(f.declare()).rejects.toThrow(
      'invalid or expired',
    );
  });

  it('rejects authoritative reconstruction failure without writing', async () => {
    const f = fixture();

    eligibility.mockRejectedValueOnce(
      new Error('Purse reconciliation failed'),
    );

    await expect(f.declare()).rejects.toThrow(
      'Purse reconciliation failed',
    );

    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });
});

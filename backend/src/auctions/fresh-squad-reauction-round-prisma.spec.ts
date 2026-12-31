import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

const mocks = vi.hoisted(() => ({
  eligibility: vi.fn(),
}));

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFreshSquadReauctionEligibility: mocks.eligibility,
}));

import {
  startLockedReauctionRound,
  createLockedReauctionRound,
  requestLockedReauctionPlayer,
  withdrawLockedReauctionRequest,
  readLockedReauctionHostSelection,
  finalizeLockedReauctionRound,
  readLockedReauctionTeamRequests,
  cancelLockedReauctionDraft,
} from './fresh-squad-reauction-round-prisma.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const auctionId = id(100);
const roundId = id(200);
const teamId = id(10);
const playerId = id(1);
const requestId = id(300);

const input = {
  auctionId,
  roundId,
  teamId,
  auctionPlayerId: playerId,
};

function fixture() {
  vi.clearAllMocks();

  const eligibility = {
    auctionId,
    totalTeamCount: 2,
    completedTeamCount: 0,
    eligible: [{
      auctionPlayerId: playerId,
      eligibleTeamIds: [teamId],
    }],
  };

  mocks.eligibility.mockResolvedValue(eligibility);

  const round = {
    id: roundId,
    auctionId,
    status: 'DRAFT',
    roundNumber: 1,
    finalizedAt: null,
    startedAt: null,
    completedAt: null,
  };

  const team = {
    id: teamId,
    auctionId,
    ownerId: id(500),
    ownerUserId: id(500),
    squadCompletedAt: null,
    squadCompletionSource: null,
  };

  const request = {
    id: requestId,
    auctionId,
    roundId,
    teamId,
    auctionPlayerId: playerId,
    withdrawnAt: null,
  };

  const db = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: auctionId }]),
    reauctionRound: {
      count: vi.fn().mockResolvedValue(0),
      findFirst: vi.fn().mockResolvedValue(round),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(round),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    reauctionRequest: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([request]),
      create: vi.fn().mockResolvedValue(request),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(request),
    },
    reauctionAttempt: {
      count: vi.fn().mockResolvedValue(0),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionTeam: {
      findFirst: vi.fn().mockResolvedValue(team),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([{
        id: playerId,
        teamId: null,
        soldPrice: null,
        basePrice: new Prisma.Decimal('100.00'),
      }]),
    },
  };

  return {
    db,
    tx: db as unknown as Prisma.TransactionClient,
    eligibility,
    round,
    team,
    request,
  };
}

describe('staged reauction transactional persistence', () => {
  it('locks parent before reading eligibility', async () => {
    const f = fixture();

    await createLockedReauctionRound(f.tx, auctionId);

    expect(f.db.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.eligibility.mock.invocationCallOrder[0],
      );
  });

  it('creates a draft first round', async () => {
    const f = fixture();

    await createLockedReauctionRound(f.tx, auctionId);

    expect(f.db.reauctionRound.create).toHaveBeenCalledWith({
      data: {
        auctionId,
        roundNumber: 1,
        status: 'DRAFT',
      },
    });
  });

  it('numbers a round after cancellation', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'CANCELLED' },
    ]);

    await createLockedReauctionRound(f.tx, auctionId);

    expect(f.db.reauctionRound.create).toHaveBeenCalledWith({
      data: {
        auctionId,
        roundNumber: 2,
        status: 'DRAFT',
      },
    });
  });

  it('rejects missing parent', async () => {
    const f = fixture();
    f.db.$queryRaw.mockResolvedValue([]);

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('Auction does not exist');

    expect(mocks.eligibility).not.toHaveBeenCalled();
  });

  it('rejects active or finalized historical rounds', async () => {
    const f = fixture();
    f.db.reauctionRound.count.mockResolvedValue(1);

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('Active or finalized reauction round');
  });

  it('creates the next round after verified completed history', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
    ]);

    await createLockedReauctionRound(f.tx, auctionId);

    expect(mocks.eligibility).toHaveBeenCalledWith(
      f.tx,
      auctionId,
    );

    expect(f.db.reauctionRound.create).toHaveBeenCalledWith({
      data: {
        auctionId,
        roundNumber: 2,
        status: 'DRAFT',
      },
    });
  });

  it('preserves numbering across completed and cancelled rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
      { roundNumber: 2, status: 'CANCELLED' },
      { roundNumber: 3, status: 'COMPLETED' },
    ]);

    await createLockedReauctionRound(f.tx, auctionId);

    expect(f.db.reauctionRound.create).toHaveBeenCalledWith({
      data: {
        auctionId,
        roundNumber: 4,
        status: 'DRAFT',
      },
    });
  });

  it('rejects creation when authoritative history fails', async () => {
    const f = fixture();

    mocks.eligibility.mockRejectedValue(
      new Error('Invalid historical accounting'),
    );

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('Invalid historical accounting');

    expect(f.db.reauctionRound.create).not.toHaveBeenCalled();
  });

  it.each(['ACTIVE', 'FINALIZED', 'DRAFT'])(
    'rejects creation alongside an existing %s round',
    async status => {
      const f = fixture();

      f.db.reauctionRound.findMany.mockResolvedValue([
        { roundNumber: 1, status: 'COMPLETED' },
        { roundNumber: 2, status },
      ]);

      await expect(
        createLockedReauctionRound(f.tx, auctionId),
      ).rejects.toThrow('existing reauction round');

      expect(f.db.reauctionRound.create).not.toHaveBeenCalled();
    },
  );

  it('rejects gaps in historical round numbering', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
      { roundNumber: 3, status: 'CANCELLED' },
    ]);

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow();

    expect(f.db.reauctionRound.create).not.toHaveBeenCalled();
  });

  it('rejects duplicate historical round numbers', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
      { roundNumber: 1, status: 'CANCELLED' },
    ]);

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow();

    expect(f.db.reauctionRound.create).not.toHaveBeenCalled();
  });

  it('rejects subsequent rounds when no players remain eligible', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
    ]);

    mocks.eligibility.mockResolvedValue({
      ...f.eligibility,
      eligible: [],
    });

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('No eligible reauction players');

    expect(f.db.reauctionRound.create).not.toHaveBeenCalled();
  });

  it('permits eligible requests after completed historical rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      { roundNumber: 1, status: 'COMPLETED' },
      { roundNumber: 2, status: 'DRAFT' },
    ]);

    await requestLockedReauctionPlayer(f.tx, input);

    expect(f.db.reauctionRequest.create)
      .toHaveBeenCalledWith({ data: input });
  });

  it('rejects an existing draft', async () => {
    const f = fixture();
    f.db.reauctionRound.findMany.mockResolvedValue([f.round]);

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('existing reauction round');
  });

  it('rejects an empty eligible pool', async () => {
    const f = fixture();

    mocks.eligibility.mockResolvedValue({
      ...f.eligibility,
      eligible: [],
    });

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('No eligible reauction players');
  });

  it('rejects when all teams are complete', async () => {
    const f = fixture();

    mocks.eligibility.mockResolvedValue({
      ...f.eligibility,
      completedTeamCount: 2,
    });

    await expect(
      createLockedReauctionRound(f.tx, auctionId),
    ).rejects.toThrow('All squads are complete');
  });

  it('creates an eligible team request', async () => {
    const f = fixture();

    await requestLockedReauctionPlayer(f.tx, input);

    expect(f.db.reauctionRequest.create)
      .toHaveBeenCalledWith({ data: input });
  });

  it('restores a withdrawn request with CAS', async () => {
    const f = fixture();
    const withdrawnAt = new Date();

    f.db.reauctionRequest.findFirst.mockResolvedValue({
      ...f.request,
      withdrawnAt,
    });

    await requestLockedReauctionPlayer(f.tx, input);

    expect(f.db.reauctionRequest.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          id: requestId,
          teamId,
          withdrawnAt,
        }),
        data: { withdrawnAt: null },
      }));
  });

  it('rejects duplicate active requests', async () => {
    const f = fixture();
    f.db.reauctionRequest.findFirst.mockResolvedValue(f.request);

    await expect(
      requestLockedReauctionPlayer(f.tx, input),
    ).rejects.toThrow('Duplicate active request');
  });

  it('rejects unavailable teams', async () => {
    const f = fixture();
    f.db.auctionTeam.findFirst.mockResolvedValue(null);

    await expect(
      requestLockedReauctionPlayer(f.tx, input),
    ).rejects.toThrow('team is unavailable');
  });

  it('rejects finalized rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findFirst.mockResolvedValue({
      ...f.round,
      status: 'FINALIZED',
    });

    await expect(
      requestLockedReauctionPlayer(f.tx, input),
    ).rejects.toThrow('not editable');
  });

  it('withdraws only the scoped request', async () => {
    const f = fixture();
    f.db.reauctionRequest.findFirst.mockResolvedValue(f.request);

    await withdrawLockedReauctionRequest(f.tx, {
      auctionId, roundId, teamId, requestId,
    });

    expect(f.db.reauctionRequest.updateMany)
      .toHaveBeenCalledWith({
        where: {
          id: requestId,
          auctionId,
          roundId,
          teamId,
          withdrawnAt: null,
        },
        data: { withdrawnAt: expect.any(Date) },
      });
  });

  it('rejects inaccessible withdrawal requests', async () => {
    const f = fixture();

    await expect(
      withdrawLockedReauctionRequest(f.tx, {
        auctionId, roundId, teamId, requestId,
      }),
    ).rejects.toThrow('request unavailable');

    expect(f.db.reauctionRequest.updateMany)
      .not.toHaveBeenCalled();
  });

  it('aggregates requests for host selection', async () => {
    const f = fixture();

    const result = await readLockedReauctionHostSelection(
      f.tx, auctionId, roundId,
    );

    expect(result.requests).toEqual([{
      auctionPlayerId: playerId,
      requestingTeamIds: [teamId],
    }]);
  });

  it('persists queue using original base price', async () => {
    const f = fixture();

    const result = await finalizeLockedReauctionRound(f.tx, {
      auctionId,
      roundId,
      selectedPlayerIds: [playerId],
    });

    expect(f.db.reauctionAttempt.createMany)
      .toHaveBeenCalledWith({
        data: [{
          auctionId,
          roundId,
          auctionPlayerId: playerId,
          queueOrder: 1,
          basePrice: new Prisma.Decimal('100.00'),
          status: 'QUEUED',
        }],
      });

    expect(result.status).toBe('FINALIZED');
  });

  it('persists attempts before finalizing round', async () => {
    const f = fixture();

    await finalizeLockedReauctionRound(f.tx, {
      auctionId, roundId, selectedPlayerIds: [playerId],
    });

    expect(
      f.db.reauctionAttempt.createMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.db.reauctionRound.updateMany.mock.invocationCallOrder[0],
    );
  });

  it('rejects existing draft attempts', async () => {
    const f = fixture();
    f.db.reauctionAttempt.count.mockResolvedValue(1);

    await expect(
      finalizeLockedReauctionRound(f.tx, {
        auctionId, roundId, selectedPlayerIds: [playerId],
      }),
    ).rejects.toThrow('already contains attempts');
  });

  it('rejects missing selected player rows', async () => {
    const f = fixture();
    f.db.auctionPlayer.findMany.mockResolvedValue([]);

    await expect(
      finalizeLockedReauctionRound(f.tx, {
        auctionId, roundId, selectedPlayerIds: [playerId],
      }),
    ).rejects.toThrow('inventory changed');
  });

  it('rejects incomplete queue persistence', async () => {
    const f = fixture();

    f.db.reauctionAttempt.createMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      finalizeLockedReauctionRound(f.tx, {
        auctionId, roundId, selectedPlayerIds: [playerId],
      }),
    ).rejects.toThrow('Incomplete reauction queue');

    expect(f.db.reauctionRound.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects finalization CAS conflict', async () => {
    const f = fixture();

    f.db.reauctionRound.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      finalizeLockedReauctionRound(f.tx, {
        auctionId, roundId, selectedPlayerIds: [playerId],
      }),
    ).rejects.toThrow('finalization conflict');
  });
});


describe('private reauction access and draft cancellation', () => {
  const teamInput = { auctionId, roundId, teamId };

  it('returns only the scoped team request projection', async () => {
    const f = fixture();

    const result = await readLockedReauctionTeamRequests(
      f.tx, teamInput,
    );

    expect(result).toEqual({
      roundId,
      teamId,
      requests: [{
        requestId,
        auctionPlayerId: playerId,
        withdrawn: false,
        eligible: true,
      }],
    });

    expect(f.db.reauctionRequest.findMany)
      .toHaveBeenCalledWith({
        where: { auctionId, roundId, teamId },
        orderBy: [
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
      });
  });

  it('freezes the private request projection', async () => {
    const f = fixture();

    const result = await readLockedReauctionTeamRequests(
      f.tx, teamInput,
    );

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.requests)).toBe(true);
    expect(Object.isFrozen(result.requests[0])).toBe(true);
  });

  it('rejects another team request in private results', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      { ...f.request, teamId: id(11) },
    ]);

    await expect(
      readLockedReauctionTeamRequests(f.tx, teamInput),
    ).rejects.toThrow('Private request scope mismatch');
  });

  it('rejects cross-auction private requests', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      { ...f.request, auctionId: id(999) },
    ]);

    await expect(
      readLockedReauctionTeamRequests(f.tx, teamInput),
    ).rejects.toThrow('Private request scope mismatch');
  });

  it('rejects cross-round private requests', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      { ...f.request, roundId: id(999) },
    ]);

    await expect(
      readLockedReauctionTeamRequests(f.tx, teamInput),
    ).rejects.toThrow('Private request scope mismatch');
  });

  it('rejects duplicate private requests', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      f.request, f.request,
    ]);

    await expect(
      readLockedReauctionTeamRequests(f.tx, teamInput),
    ).rejects.toThrow('Duplicate private request');
  });

  it('preserves withdrawn request history', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      { ...f.request, withdrawnAt: new Date() },
    ]);

    const result = await readLockedReauctionTeamRequests(
      f.tx, teamInput,
    );

    expect(result.requests[0].withdrawn).toBe(true);
  });

  it('marks no-longer-eligible requests', async () => {
    const f = fixture();

    mocks.eligibility.mockResolvedValue({
      ...f.eligibility,
      eligible: [],
    });

    const result = await readLockedReauctionTeamRequests(
      f.tx, teamInput,
    );

    expect(result.requests[0].eligible).toBe(false);
  });

  it('does not disclose other eligible team identities', async () => {
    const f = fixture();

    mocks.eligibility.mockResolvedValue({
      ...f.eligibility,
      eligible: [{
        auctionPlayerId: playerId,
        eligibleTeamIds: [teamId, id(11)],
      }],
    });

    const result = await readLockedReauctionTeamRequests(
      f.tx, teamInput,
    );

    expect(JSON.stringify(result)).not.toContain(id(11));
  });

  it('rejects a cross-auction draft row', async () => {
    const f = fixture();

    f.db.reauctionRound.findFirst.mockResolvedValue({
      ...f.round,
      auctionId: id(999),
    });

    await expect(
      readLockedReauctionTeamRequests(f.tx, teamInput),
    ).rejects.toThrow('not editable');
  });

  it('rejects cross-round persisted request restoration', async () => {
    const f = fixture();

    f.db.reauctionRequest.findFirst.mockResolvedValue({
      ...f.request,
      roundId: id(999),
      withdrawnAt: new Date(),
    });

    await expect(
      requestLockedReauctionPlayer(f.tx, input),
    ).rejects.toThrow('Persisted request identity mismatch');

    expect(f.db.reauctionRequest.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects cross-team withdrawal results', async () => {
    const f = fixture();

    f.db.reauctionRequest.findFirst.mockResolvedValue({
      ...f.request,
      teamId: id(11),
    });

    await expect(
      withdrawLockedReauctionRequest(f.tx, {
        auctionId, roundId, teamId, requestId,
      }),
    ).rejects.toThrow('request unavailable');
  });

  it('rejects cross-auction host aggregation rows', async () => {
    const f = fixture();

    f.db.reauctionRequest.findMany.mockResolvedValue([
      { ...f.request, auctionId: id(999) },
    ]);

    await expect(
      readLockedReauctionHostSelection(
        f.tx, auctionId, roundId,
      ),
    ).rejects.toThrow('Persisted request scope mismatch');
  });

  it('cancels an empty draft with CAS', async () => {
    const f = fixture();

    const result = await cancelLockedReauctionDraft(
      f.tx, { auctionId, roundId },
    );

    expect(result.status).toBe('CANCELLED');

    expect(f.db.reauctionRound.updateMany)
      .toHaveBeenCalledWith({
        where: {
          id: roundId,
          auctionId,
          status: 'DRAFT',
          finalizedAt: null,
          startedAt: null,
          completedAt: null,
        },
        data: {
          status: 'CANCELLED',
          completedAt: expect.any(Date),
        },
      });

    expect(f.db.reauctionRequest.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects cancellation after finalization', async () => {
    const f = fixture();

    f.db.reauctionRound.findFirst.mockResolvedValue({
      ...f.round,
      status: 'FINALIZED',
    });

    await expect(
      cancelLockedReauctionDraft(
        f.tx, { auctionId, roundId },
      ),
    ).rejects.toThrow('not editable');
  });

  it('rejects cancellation with persisted attempts', async () => {
    const f = fixture();

    f.db.reauctionAttempt.count.mockResolvedValue(1);

    await expect(
      cancelLockedReauctionDraft(
        f.tx, { auctionId, roundId },
      ),
    ).rejects.toThrow('contains persisted attempts');
  });

  it('rejects cancellation CAS conflicts', async () => {
    const f = fixture();

    f.db.reauctionRound.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      cancelLockedReauctionDraft(
        f.tx, { auctionId, roundId },
      ),
    ).rejects.toThrow('cancellation conflict');
  });
});


describe('transactional reauction activation', () => {
  function activationFixture() {
    const f = fixture();

    const round = {
      id: roundId,
      auctionId,
      status: 'FINALIZED',
      finalizedAt: new Date(Date.now() - 1000),
      startedAt: null,
      completedAt: null,
    };

    const attempt = {
      id: id(901),
      auctionPlayerId: playerId,
      queueOrder: 1,
      status: 'QUEUED',
      basePrice: '100.00',
    };

    const state = {
      ...f.eligibility,
      finalizedQueue: [attempt],
    };

    mocks.eligibility.mockResolvedValue(state);
    f.db.reauctionRound.findFirst.mockResolvedValue(round);
    f.db.reauctionRound.updateMany.mockResolvedValue({ count: 1 });

    const updateAttempt = vi.fn().mockResolvedValue({ count: 1 });

    Object.assign(f.db.reauctionAttempt, {
      updateMany: updateAttempt,
    });

    return { ...f, round, attempt, state, updateAttempt };
  }

  it('activates the verified first attempt for exactly 15 seconds', async () => {
    const f = activationFixture();

    const result = await startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    );

    expect(result.attemptId).toBe(f.attempt.id);

    expect(
      Date.parse(result.biddingEndsAt) -
      Date.parse(result.biddingStartedAt),
    ).toBe(15000);

    expect(mocks.eligibility).toHaveBeenCalledWith(
      f.tx, auctionId, roundId,
    );

    expect(f.updateAttempt).toHaveBeenCalledTimes(1);

    expect(f.db.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.eligibility.mock.invocationCallOrder[0]);
  });

  it('activates only the first attempt in a verified multi-player queue', async () => {
    const f = activationFixture();

    const secondPlayer = id(902);

    f.state.eligible.push({
      auctionPlayerId: secondPlayer,
      eligibleTeamIds: [teamId],
    });

    f.state.finalizedQueue.push({
      ...f.attempt,
      id: id(903),
      auctionPlayerId: secondPlayer,
      queueOrder: 2,
    });

    const result = await startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    );

    expect(result.attemptId).toBe(f.attempt.id);
    expect(f.updateAttempt).toHaveBeenCalledTimes(1);

    expect(f.updateAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: f.attempt.id,
          queueOrder: 1,
          status: 'QUEUED',
        }),
      }),
    );
  });

  it('rejects activation when every team has completed its squad', async () => {
    const f = activationFixture();

    f.state.completedTeamCount = f.state.totalTeamCount;

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Reauction activation is unavailable');

    expect(f.db.reauctionRound.updateMany).not.toHaveBeenCalled();
    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects a foreign verified eligibility state', async () => {
    const f = activationFixture();

    f.state.auctionId = id(999);

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Reauction activation is unavailable');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects duplicate attempt identities before activation', async () => {
    const f = activationFixture();

    const secondPlayer = id(902);

    f.state.eligible.push({
      auctionPlayerId: secondPlayer,
      eligibleTeamIds: [teamId],
    });

    f.state.finalizedQueue.push({
      ...f.attempt,
      auctionPlayerId: secondPlayer,
      queueOrder: 2,
    });

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Finalized queue is no longer eligible');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects an already progressed queue before activation', async () => {
    const f = activationFixture();

    f.attempt.status = 'LIVE';

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Finalized queue is no longer eligible');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects a missing finalized queue', async () => {
    const f = activationFixture();
    f.state.finalizedQueue.length = 0;

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Verified finalized queue is empty');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects an ineligible queued player', async () => {
    const f = activationFixture();
    f.attempt.auctionPlayerId = id(999);

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Finalized queue is no longer eligible');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects invalid queue ordering', async () => {
    const f = activationFixture();
    f.attempt.queueOrder = 2;

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Finalized queue is no longer eligible');
  });

  it('rejects an already active round', async () => {
    const f = activationFixture();
    f.round.status = 'ACTIVE';

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Invalid finalized activation round');
  });

  it('rejects a concurrent round transition', async () => {
    const f = activationFixture();

    f.db.reauctionRound.updateMany.mockResolvedValue({ count: 0 });

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Concurrent reauction activation');

    expect(f.updateAttempt).not.toHaveBeenCalled();
  });

  it('rejects a concurrent attempt transition', async () => {
    const f = activationFixture();

    f.updateAttempt.mockResolvedValue({ count: 0 });

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Concurrent reauction attempt activation');
  });

  it('propagates historical integrity failures before writing', async () => {
    const f = activationFixture();

    mocks.eligibility.mockRejectedValue(
      new Error('Historical integrity failure'),
    );

    await expect(startLockedReauctionRound(
      f.tx, { auctionId, roundId },
    )).rejects.toThrow('Historical integrity failure');

    expect(f.db.reauctionRound.updateMany).not.toHaveBeenCalled();
    expect(f.updateAttempt).not.toHaveBeenCalled();
  });
});

import {
  readLockedPausedReauctionHistory,
} from './fresh-squad-reauction-history-prisma.js';

import { readLockedCompletedReauctionHistory } from './fresh-squad-reauction-history-prisma.js';
import { describe, expect, it, vi } from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readLockedCompletedReauctionHistory as read,
} from './fresh-squad-reauction-history-prisma.js';

type Input = Parameters<typeof read>[1];

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function date(n: number): Date {
  return new Date(1700000000000 + n);
}

function fixture() {
  const input: Input = {
    auctionId: id(100),
    originalResults: [
      {
        auctionPlayerId: id(1),
        status: 'UNSOLD',
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        isOverseas: true,
      },
      {
        auctionPlayerId: id(2),
        status: 'UNSOLD',
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        isOverseas: false,
      },
    ],
    teams: [
      {
        teamId: id(10),
        totalPurse: '1000.00',
        remainingPurse: '850.00',
        squadCompletedAt: null,
      },
      {
        teamId: id(11),
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
        squadCompletedAt: null,
      },
    ],
  };

  const rounds = [{
    id: id(20),
    auctionId: id(100),
    roundNumber: 1,
    status: 'COMPLETED',
    createdAt: date(1000),
    finalizedAt: date(2000) as Date | null,
    startedAt: date(3000) as Date | null,
    completedAt: date(40000) as Date | null,
  }];

  const attempts = [{
    id: id(30),
    auctionId: id(100),
    roundId: id(20),
    auctionPlayerId: id(1),
    queueOrder: 1,
    status: 'SOLD',
    basePrice: new Prisma.Decimal('100.00'),
    soldPrice: new Prisma.Decimal('150.00') as
      Prisma.Decimal | null,
    teamId: id(10) as string | null,
    biddingStartedAt: date(3000) as Date | null,
    biddingEndsAt: date(34000) as Date | null,
    completedAt: date(35000) as Date | null,
  }];

  const bids = [{
    id: id(40),
    auctionId: id(100),
    auctionPlayerId: id(1),
    reauctionAttemptId: id(30) as string | null,
    teamId: id(10),
    amount: new Prisma.Decimal('150.00'),
    status: 'VALID',
    createdAt: date(4000),
  }];

  const db = {
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue(rounds),
    },
    reauctionAttempt: {
      findMany: vi.fn().mockResolvedValue(attempts),
    },
    bid: {
      findMany: vi.fn().mockResolvedValue(bids),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  return { input, rounds, attempts, bids, db, tx };
}

describe('Completed reauction history Prisma integration', () => {
  it('reconciles purchases and winning bids together', async () => {
    const f = fixture();

    const result = await read(f.tx, f.input);

    expect(result).toMatchObject({
      auctionId: id(100),
      roundCount: 1,
      completedRoundCount: 1,
      attemptCount: 1,
      remainingUnsoldPlayerIds: [id(2)],
    });

    expect(result.accounting[0]).toMatchObject({
      squadSize: 1,
      overseasPlayers: 1,
      spentMinor: 15000n,
      remainingMinor: 85000n,
    });

    expect(result.verifiedBids[0]).toMatchObject({
      winningBidId: id(40),
      winningTeamId: id(10),
      winningAmount: '150.00',
    });
  });

  it('scopes round queries to the parent auction', async () => {
    const f = fixture();

    await read(f.tx, f.input);

    expect(
      f.db.reauctionRound.findMany,
    ).toHaveBeenCalledWith({
      where: { auctionId: id(100) },
      orderBy: { roundNumber: 'asc' },
    });
  });

  it('queries cross-reference candidates for integrity', async () => {
    const f = fixture();

    await read(f.tx, f.input);

    expect(
      f.db.reauctionAttempt.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { auctionId: id(100) },
            { roundId: { in: [id(20)] } },
            { auctionPlayerId: { in: [id(1), id(2)] } },
            { teamId: { in: [id(10), id(11)] } },
          ],
        },
      }),
    );
  });

  it('retrieves only attempt-associated bid history', async () => {
    const f = fixture();

    await read(f.tx, f.input);

    expect(f.db.bid.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          reauctionAttemptId: { not: null },
        }),
      }),
    );
  });

  it('rejects a foreign auction round', async () => {
    const f = fixture();

    f.rounds[0].auctionId = id(999);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a missing round number', async () => {
    const f = fixture();

    f.rounds[0].roundNumber = 2;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it.each([
    'DRAFT',
    'FINALIZED',
    'ACTIVE',
  ])('rejects an open %s round', async status => {
    const f = fixture();

    f.rounds[0].status = status;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects invalid round timestamps', async () => {
    const f = fixture();

    f.rounds[0].startedAt = date(999);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a completed round without attempts', async () => {
    const f = fixture();

    f.attempts.length = 0;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects attempts referencing unknown rounds', async () => {
    const f = fixture();

    f.attempts[0].roundId = id(999);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects attempts referencing another auction', async () => {
    const f = fixture();

    f.attempts[0].auctionId = id(999);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects duplicate attempt identities', async () => {
    const f = fixture();

    f.attempts.push({ ...f.attempts[0] });

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it.each(['LIVE', 'QUEUED'])(
    'rejects unresolved %s attempts',
    async status => {
      const f = fixture();

      f.attempts[0].status = status;

      await expect(read(f.tx, f.input)).rejects.toThrow();
    },
  );

  it('rejects missing queue positions', async () => {
    const f = fixture();

    f.attempts[0].queueOrder = 2;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects attempts outside the round window', async () => {
    const f = fixture();

    f.attempts[0].completedAt = date(41000);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects overlapping historical attempts', async () => {
    const f = fixture();

    f.attempts.push({
      ...f.attempts[0],
      id: id(31),
      auctionPlayerId: id(2),
      queueOrder: 2,
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
    });

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a missing winning bid', async () => {
    const f = fixture();

    f.bids.length = 0;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects an incorrect winning amount', async () => {
    const f = fixture();

    f.bids[0].amount = new Prisma.Decimal('160.00');

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects an original bid in reauction history', async () => {
    const f = fixture();

    f.bids[0].reauctionAttemptId = null;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects cross-attempt bid references', async () => {
    const f = fixture();

    f.bids[0].reauctionAttemptId = id(999);

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects incorrect purse reconciliation', async () => {
    const f = fixture();

    const input = {
      ...f.input,
      teams: f.input.teams.map(team => ({
        ...team,
        remainingPurse: '1000.00',
      })),
    };

    await expect(read(f.tx, input)).rejects.toThrow();
  });

  it('rejects changed original base prices', async () => {
    const f = fixture();

    f.attempts[0].basePrice =
      new Prisma.Decimal('90.00');

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('accepts empty history before the first round', async () => {
    const f = fixture();

    f.rounds.length = 0;
    f.attempts.length = 0;
    f.bids.length = 0;

    const result = await read(f.tx, {
      ...f.input,
      teams: f.input.teams.map(team => ({
        ...team,
        remainingPurse: '1000.00',
      })),
    });

    expect(result.roundCount).toBe(0);

    expect(result.remainingUnsoldPlayerIds).toEqual([
      id(1), id(2),
    ]);
  });

  it('accepts cancelled rounds without attempts', async () => {
    const f = fixture();

    f.rounds[0].status = 'CANCELLED';
    f.rounds[0].finalizedAt = null;
    f.rounds[0].startedAt = null;

    f.attempts.length = 0;
    f.bids.length = 0;

    const result = await read(f.tx, {
      ...f.input,
      teams: f.input.teams.map(team => ({
        ...team,
        remainingPurse: '1000.00',
      })),
    });

    expect(result.roundCount).toBe(1);
    expect(result.completedRoundCount).toBe(0);
  });

  it('rejects attempts belonging to cancelled rounds', async () => {
    const f = fixture();

    f.rounds[0].status = 'CANCELLED';
    f.rounds[0].finalizedAt = null;
    f.rounds[0].startedAt = null;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('propagates database read failures', async () => {
    const f = fixture();

    f.db.bid.findMany.mockRejectedValue(
      new Error('Database unavailable'),
    );

    await expect(read(f.tx, f.input)).rejects.toThrow(
      'Database unavailable',
    );
  });

  it('rejects a null persisted base price', async () => {
    const f = fixture();

    f.attempts[0].basePrice =
      null as unknown as Prisma.Decimal;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a null persisted bid amount', async () => {
    const f = fixture();

    f.bids[0].amount =
      null as unknown as Prisma.Decimal;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a malformed persisted base price', async () => {
    const f = fixture();

    f.attempts[0].basePrice =
      {} as unknown as Prisma.Decimal;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a malformed non-null persisted sale price', async () => {
    const f = fixture();

    f.attempts[0].soldPrice =
      {} as unknown as Prisma.Decimal;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a malformed persisted bid amount', async () => {
    const f = fixture();

    f.bids[0].amount =
      {} as unknown as Prisma.Decimal;

    await expect(read(f.tx, f.input)).rejects.toThrow();
  });

  it('rejects a later round after terminal queue omission', async () => {
    const f = fixture();

    f.attempts[0].status = 'NOT_AUCTIONED';
    f.attempts[0].teamId = null;
    f.attempts[0].soldPrice = null;
    f.attempts[0].biddingStartedAt = null;
    f.attempts[0].biddingEndsAt = null;
    f.attempts[0].completedAt = null;

    f.bids.length = 0;

    f.rounds.push({
      ...f.rounds[0],
      id: id(21),
      roundNumber: 2,
      status: 'CANCELLED',
      createdAt: date(41000),
      finalizedAt: null,
      startedAt: null,
      completedAt: date(42000),
    });

    await expect(read(f.tx, f.input)).rejects.toThrow(
      'Historical round exists after terminal queue omission',
    );
  });

  function appendDraft(f: ReturnType<typeof fixture>) {
    f.rounds.push({
      ...f.rounds[0],
      id: id(21),
      roundNumber: 2,
      status: 'DRAFT',
      createdAt: date(41000),
      finalizedAt: null,
      startedAt: null,
      completedAt: null,
    });
  }

  it('accepts an explicitly allowed pristine final draft', async () => {
    const f = fixture();

    appendDraft(f);

    const result = await read(f.tx, {
      ...f.input,
      allowCurrentDraft: true,
    });

    expect(result.currentDraftId).toBe(id(21));
    expect(result.completedRoundCount).toBe(1);
    expect(result.roundCount).toBe(2);
    expect(result.remainingUnsoldPlayerIds).toEqual([id(2)]);
  });

  it('rejects a current draft without explicit permission', async () => {
    const f = fixture();

    appendDraft(f);

    await expect(read(f.tx, f.input)).rejects.toThrow(
      'Invalid current historical draft',
    );
  });

  it.each([
    'finalizedAt',
    'startedAt',
    'completedAt',
  ] as const)('rejects draft containing %s', async field => {
    const f = fixture();

    appendDraft(f);
    f.rounds[1][field] = date(42000);

    await expect(read(f.tx, {
      ...f.input,
      allowCurrentDraft: true,
    })).rejects.toThrow('Invalid current historical draft');
  });

  it('rejects a draft overlapping the completed round', async () => {
    const f = fixture();

    appendDraft(f);
    f.rounds[1].createdAt = date(39000);

    await expect(read(f.tx, {
      ...f.input,
      allowCurrentDraft: true,
    })).rejects.toThrow('Invalid current historical draft');
  });

  it('rejects attempts belonging to the current draft', async () => {
    const f = fixture();

    appendDraft(f);

    f.attempts.push({
      ...f.attempts[0],
      id: id(31),
      roundId: id(21),
      auctionPlayerId: id(2),
      status: 'QUEUED',
      soldPrice: null,
      teamId: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    });

    await expect(read(f.tx, {
      ...f.input,
      allowCurrentDraft: true,
    })).rejects.toThrow(
      'Attempt references invalid completed round',
    );
  });

  it('rejects multiple current drafts', async () => {
    const f = fixture();

    appendDraft(f);

    f.rounds.push({
      ...f.rounds[1],
      id: id(22),
      roundNumber: 3,
      createdAt: date(42000),
    });

    await expect(read(f.tx, {
      ...f.input,
      allowCurrentDraft: true,
    })).rejects.toThrow('Invalid current historical draft');
  });

  it.each(['FINALIZED', 'ACTIVE'])(
    'rejects %s even when draft support is enabled',
    async status => {
      const f = fixture();

      appendDraft(f);

      f.rounds[1].status = status;
      f.rounds[1].completedAt = date(45000);

      await expect(read(f.tx, {
        ...f.input,
        allowCurrentDraft: true,
      })).rejects.toThrow(
        status === 'FINALIZED'
          ? 'Invalid current finalized round'
          : 'Open reauction round requires live-state reader',
      );
    },
  );

  it('returns immutable verified history', async () => {
    const f = fixture();

    const result = await read(f.tx, f.input);

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.accounting)).toBe(true);
    expect(Object.isFrozen(result.verifiedBids)).toBe(true);

    expect(
      Object.isFrozen(result.remainingUnsoldPlayerIds),
    ).toBe(true);
  });
});

describe('explicit finalized history boundary', () => {
  const uuid = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  function finalizedFixture() {
    const now = Date.now();

    const round = {
      id: uuid(200),
      auctionId: uuid(100),
      roundNumber: 1,
      status: 'FINALIZED',
      createdAt: new Date(now - 2000),
      finalizedAt: new Date(now - 1000),
      startedAt: null,
      completedAt: null,
    };

    const attempt = {
      id: uuid(300),
      auctionId: uuid(100),
      roundId: round.id,
      auctionPlayerId: uuid(1),
      queueOrder: 1,
      status: 'QUEUED',
      basePrice: new Prisma.Decimal('100.00'),
      teamId: null,
      soldPrice: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    };

    const db = {
      reauctionRound: {
        findMany: vi.fn().mockResolvedValue([round]),
      },
      reauctionAttempt: {
        findMany: vi.fn().mockResolvedValue([attempt]),
      },
      bid: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    const input = {
      auctionId: uuid(100),
      expectedFinalizedRoundId: round.id,
      originalResults: [{
        auctionPlayerId: uuid(1),
        status: 'UNSOLD' as const,
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        isOverseas: false,
      }],
      teams: [10, 11].map(n => ({
        teamId: uuid(n),
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
        squadCompletedAt: null,
      })),
    };

    return {
      db, input, round, attempt,
      tx: db as unknown as Prisma.TransactionClient,
    };
  }

  it('verifies explicitly identified finalized queue', async () => {
    const f = finalizedFixture();
    const result = await readLockedCompletedReauctionHistory(
      f.tx, f.input,
    );

    expect(result.currentFinalizedId).toBe(f.round.id);
    expect(result.finalizedQueue).toHaveLength(1);
    expect(result.completedRoundCount).toBe(0);
    expect(Object.isFrozen(result.finalizedQueue)).toBe(true);
  });

  it('rejects finalized round without explicit permission', async () => {
    const f = finalizedFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        expectedFinalizedRoundId: undefined,
      },
    )).rejects.toThrow();
  });

  it('rejects mismatched finalized round identity', async () => {
    const f = finalizedFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        expectedFinalizedRoundId: uuid(999),
      },
    )).rejects.toThrow();
  });

  it('rejects simultaneous draft and finalized modes', async () => {
    const f = finalizedFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, { ...f.input, allowCurrentDraft: true },
    )).rejects.toThrow();
  });

  it('rejects empty finalized queue', async () => {
    const f = finalizedFixture();
    f.db.reauctionAttempt.findMany.mockResolvedValue([]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects noncontiguous queue', async () => {
    const f = finalizedFixture();
    f.attempt.queueOrder = 2;

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects progressed finalized attempt', async () => {
    const f = finalizedFixture();
    f.attempt.status = 'LIVE';

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects modified base price', async () => {
    const f = finalizedFixture();
    f.attempt.basePrice = new Prisma.Decimal('200.00');

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects premature attempt bid', async () => {
    const f = finalizedFixture();

    f.db.bid.findMany.mockResolvedValue([{
      reauctionAttemptId: f.attempt.id,
    }]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects duplicate finalized player', async () => {
    const f = finalizedFixture();

    f.db.reauctionAttempt.findMany.mockResolvedValue([
      f.attempt,
      {
        ...f.attempt,
        id: uuid(301),
        queueOrder: 2,
      },
    ]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });
});

describe('explicit active history reconciliation', () => {
  const uuid = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  function activeFixture() {
    const now = Date.now();

    const round = {
      id: uuid(200),
      auctionId: uuid(100),
      roundNumber: 1,
      status: 'ACTIVE',
      createdAt: new Date(now - 10000),
      finalizedAt: new Date(now - 9000),
      startedAt: new Date(now - 8000),
      completedAt: null,
    };

    const attempt = {
      id: uuid(300),
      auctionId: uuid(100),
      roundId: round.id,
      auctionPlayerId: uuid(1),
      queueOrder: 1,
      status: 'LIVE',
      basePrice: new Prisma.Decimal('100.00'),
      soldPrice: null,
      teamId: null,
      biddingStartedAt: round.startedAt,
      biddingEndsAt: new Date(now + 22000),
      completedAt: null,
    };

    const bid = {
      id: uuid(400),
      auctionId: uuid(100),
      auctionPlayerId: uuid(1),
      reauctionAttemptId: attempt.id,
      teamId: uuid(10),
      amount: new Prisma.Decimal('100.00'),
      status: 'VALID',
      createdAt: new Date(now - 1000),
    };

    const db = {
      reauctionRound: {
        findMany: vi.fn().mockResolvedValue([round]),
      },
      reauctionAttempt: {
        findMany: vi.fn().mockResolvedValue([attempt]),
      },
      bid: {
        findMany: vi.fn().mockResolvedValue([bid]),
      },
    };

    const input = {
      auctionId: uuid(100),
      expectedActiveRoundId: round.id,
      originalResults: [{
        auctionPlayerId: uuid(1),
        status: 'UNSOLD' as const,
        basePrice: '100.00',
        soldPrice: null,
        teamId: null,
        isOverseas: false,
      }],
      teams: [10, 11].map(n => ({
        teamId: uuid(n),
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
        squadCompletedAt: null,
      })),
    };

    return {
      db, input, round, attempt, bid,
      tx: db as unknown as Prisma.TransactionClient,
    };
  }

  function frozenFixture() {
    const f = activeFixture();

    const pausedAt = new Date(
      Math.max(
        f.attempt.biddingStartedAt!.getTime(),
        f.bid.createdAt.getTime(),
      ) + 1,
    );

    const remainingMs =
      f.attempt.biddingEndsAt!.getTime() - pausedAt.getTime();

    const parent = {
      id: f.input.auctionId,
      status: 'PAUSED',
      phase: 'BIDDING',
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      emergencyPausedAt: pausedAt,
      emergencyPausePhase: 'BIDDING',
      emergencyPauseRemainingMs: remainingMs,
      emergencyPausePlayerId: f.attempt.auctionPlayerId,
      preparationEndsAt: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
    };

    const findUnique = vi.fn().mockResolvedValue(parent);

    const tx = {
      ...f.db,
      auction: { findUnique },
    } as unknown as Prisma.TransactionClient;

    return {
      ...f,
      tx,
      parent,
      pausedAt,
      findUnique,
    };
  }

  it('recovers verified frozen history and preserves the leader', async () => {
    const f = frozenFixture();

    const result = await readLockedPausedReauctionHistory(
      f.tx, f.input, f.pausedAt,
    );

    expect(result.currentActiveId).toBe(f.round.id);

    expect(result.activeState).toMatchObject({
      liveAttemptId: f.attempt.id,
      leadingTeamId: uuid(10),
      highestBid: '100.00',
      expired: false,
    });

    for (const team of result.accounting) {
      expect(team.spentMinor).toBe(0n);
      expect(team.remainingMinor).toBe(100000n);
    }
  });

  it('rejects a bid recorded after the frozen clock', async () => {
    const f = frozenFixture();

    f.bid.createdAt = new Date(f.pausedAt.getTime() + 1);

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, f.pausedAt,
      ),
    ).rejects.toThrow();
  });

  it('rejects a mismatched persisted remaining timer', async () => {
    const f = frozenFixture();

    f.parent.emergencyPauseRemainingMs -= 1;

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, f.pausedAt,
      ),
    ).rejects.toThrow();
  });

  it('rejects a mismatched persisted player identity', async () => {
    const f = frozenFixture();

    f.parent.emergencyPausePlayerId = uuid(999);

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, f.pausedAt,
      ),
    ).rejects.toThrow();
  });

  it('rejects unexplained purse deductions during pause', async () => {
    const f = frozenFixture();

    f.input.teams[0].remainingPurse = '900.00';

    await expect(
      readLockedPausedReauctionHistory(
        f.tx, f.input, f.pausedAt,
      ),
    ).rejects.toThrow();
  });

  it('verifies an explicitly identified active round', async () => {
    const f = activeFixture();

    const result = await readLockedCompletedReauctionHistory(
      f.tx, f.input,
    );

    expect(result.currentActiveId).toBe(f.round.id);
    expect(result.completedRoundCount).toBe(0);
    expect(result.activeState).toMatchObject({
      liveAttemptId: f.attempt.id,
      leadingTeamId: uuid(10),
      highestBid: '100.00',
    });
  });

  it('rejects active history without explicit identity', async () => {
    const f = activeFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        expectedActiveRoundId: undefined,
      },
    )).rejects.toThrow();
  });

  it('rejects mismatched active round identity', async () => {
    const f = activeFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        expectedActiveRoundId: uuid(999),
      },
    )).rejects.toThrow();
  });

  it('rejects simultaneous active and draft modes', async () => {
    const f = activeFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        allowCurrentDraft: true,
      },
    )).rejects.toThrow();
  });

  it('rejects simultaneous active and finalized modes', async () => {
    const f = activeFixture();

    await expect(readLockedCompletedReauctionHistory(
      f.tx, {
        ...f.input,
        expectedFinalizedRoundId: f.round.id,
      },
    )).rejects.toThrow();
  });

  it('rejects an active round with no live attempt', async () => {
    const f = activeFixture();

    f.db.reauctionAttempt.findMany.mockResolvedValue([]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects a foreign live bid', async () => {
    const f = activeFixture();

    f.bid.auctionId = uuid(999);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects unexplained purse deductions', async () => {
    const f = activeFixture();

    f.input.teams[0].remainingPurse = '900.00';

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('does not deduct the unresolved leading bid', async () => {
    const f = activeFixture();

    const result = await readLockedCompletedReauctionHistory(
      f.tx, f.input,
    );

    expect(result.accounting).toHaveLength(2);

    for (const team of result.accounting) {
      expect(team.spentMinor).toBe(0n);
      expect(team.remainingMinor).toBe(100000n);
    }
  });

  it('rejects a bid referencing an unknown attempt', async () => {
    const f = activeFixture();

    f.bid.reauctionAttemptId = uuid(999);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });


  function mixedFixture() {
    const f = activeFixture();
    const start = f.round.startedAt.getTime();

    const first = {
      ...f.attempt,
      id: uuid(301),
      auctionPlayerId: uuid(2),
      status: 'SOLD',
      soldPrice: new Prisma.Decimal('150.00'),
      teamId: uuid(11),
      biddingStartedAt: new Date(start - 31000),
      biddingEndsAt: new Date(start - 1000),
      completedAt: new Date(start),
    };

    const firstBid = {
      ...f.bid,
      id: uuid(401),
      auctionPlayerId: uuid(2),
      reauctionAttemptId: first.id,
      teamId: uuid(11),
      amount: new Prisma.Decimal('150.00'),
      createdAt: new Date(start - 30000),
    };

    f.round.createdAt = new Date(start - 33000);
    f.round.finalizedAt = new Date(start - 32000);
    f.round.startedAt = first.biddingStartedAt;

    f.attempt.queueOrder = 2;

    f.input.originalResults.push({
      ...f.input.originalResults[0],
      auctionPlayerId: uuid(2),
    });

    f.input.teams[1].remainingPurse = '850.00';

    f.db.reauctionAttempt.findMany.mockResolvedValue([
      first, f.attempt,
    ]);

    f.db.bid.findMany.mockResolvedValue([
      firstBid, f.bid,
    ]);

    return { ...f, first, firstBid };
  }

  it('reconciles settled and live attempts in the same round', async () => {
    const f = mixedFixture();

    const result = await readLockedCompletedReauctionHistory(
      f.tx, f.input,
    );

    expect(result.activeState?.liveAttemptId).toBe(
      f.attempt.id,
    );

    expect(result.accounting.find(
      team => team.teamId === uuid(11),
    )).toMatchObject({
      squadSize: 1,
      spentMinor: 15000n,
      remainingMinor: 85000n,
    });

    expect(result.accounting.find(
      team => team.teamId === uuid(10),
    )).toMatchObject({
      squadSize: 0,
      spentMinor: 0n,
      remainingMinor: 100000n,
    });
  });

  it('rejects a missing active-round purchase deduction', async () => {
    const f = mixedFixture();

    f.input.teams[1].remainingPurse = '1000.00';

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects duplicate bid identity across settled and live attempts', async () => {
    const f = mixedFixture();

    f.firstBid.id = f.bid.id;

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow(
      'Duplicate or invalid global bid identity',
    );
  });

  it('rejects a settled attempt with no winning bid', async () => {
    const f = mixedFixture();

    f.db.bid.findMany.mockResolvedValue([f.bid]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects a mismatched settled purchase price', async () => {
    const f = mixedFixture();

    f.firstBid.amount = new Prisma.Decimal('140.00');

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects premature bids for queued attempts', async () => {
    const f = mixedFixture();

    const queued = {
      ...f.attempt,
      id: uuid(302),
      auctionPlayerId: uuid(3),
      queueOrder: 3,
      status: 'QUEUED',
      biddingStartedAt: null,
      biddingEndsAt: null,
    };

    f.input.originalResults.push({
      ...f.input.originalResults[0],
      auctionPlayerId: uuid(3),
    });

    f.db.reauctionAttempt.findMany.mockResolvedValue([
      f.first, f.attempt, queued,
    ]);

    f.db.bid.findMany.mockResolvedValue([
      f.firstBid,
      f.bid,
      {
        ...f.bid,
        id: uuid(402),
        auctionPlayerId: uuid(3),
        reauctionAttemptId: queued.id,
      },
    ]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects repeated player identity inside the active round', async () => {
    const f = mixedFixture();

    f.first.auctionPlayerId = f.attempt.auctionPlayerId;
    f.firstBid.auctionPlayerId = f.attempt.auctionPlayerId;

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('rejects an overlapping active attempt', async () => {
    const f = mixedFixture();

    f.first.completedAt = new Date(
      f.attempt.biddingStartedAt.getTime() + 1,
    );

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

  it('reconciles purchases from a previous completed round', async () => {
    const f = mixedFixture();

    const completed = {
      ...f.round,
      id: uuid(199),
      roundNumber: 1,
      status: 'COMPLETED',
      completedAt: f.first.completedAt,
    };

    f.first.roundId = completed.id;

    f.round.roundNumber = 2;
    f.round.createdAt = f.first.completedAt;
    f.round.finalizedAt = f.first.completedAt;
    f.round.startedAt = f.attempt.biddingStartedAt;

    f.attempt.queueOrder = 1;

    f.db.reauctionRound.findMany.mockResolvedValue([
      completed, f.round,
    ]);

    const result = await readLockedCompletedReauctionHistory(
      f.tx, f.input,
    );

    expect(result.completedRoundCount).toBe(1);

    expect(result.accounting.find(
      team => team.teamId === uuid(11),
    )).toMatchObject({
      squadSize: 1,
      spentMinor: 15000n,
      remainingMinor: 85000n,
    });
  });

  it('rejects a previously purchased player in a subsequent round', async () => {
    const f = mixedFixture();

    const completed = {
      ...f.round,
      id: uuid(199),
      roundNumber: 1,
      status: 'COMPLETED',
      completedAt: f.first.completedAt,
    };

    f.first.roundId = completed.id;

    f.round.roundNumber = 2;
    f.round.createdAt = f.first.completedAt;
    f.round.finalizedAt = f.first.completedAt;
    f.round.startedAt = f.attempt.biddingStartedAt;

    f.attempt.queueOrder = 1;
    f.attempt.auctionPlayerId = f.first.auctionPlayerId;
    f.bid.auctionPlayerId = f.first.auctionPlayerId;

    f.db.reauctionRound.findMany.mockResolvedValue([
      completed, f.round,
    ]);

    await expect(readLockedCompletedReauctionHistory(
      f.tx, f.input,
    )).rejects.toThrow();
  });

});

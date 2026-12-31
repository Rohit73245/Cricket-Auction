import { describe, expect, it, vi } from 'vitest';

import {
  recoverFreshSquadExhaustion,
} from './fresh-squad-exhaustion-recovery.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';

function fixture() {
  const auction = {
    id: AUCTION,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    queueFinalizedAt: new Date(Date.now() - 600000),
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
  };

  const players = [
    {
      id: '20000000-0000-4000-8000-000000000001',
      auctionId: AUCTION,
      status: 'SOLD',
    },
    {
      id: '20000000-0000-4000-8000-000000000002',
      auctionId: AUCTION,
      status: 'UNSOLD',
    },
  ];

  const teams = [
    {
      id: '30000000-0000-4000-8000-000000000001',
      auctionId: AUCTION,
      squadCompletedAt: null as Date | null,
      squadCompletionSource: null as string | null,
    },
    {
      id: '30000000-0000-4000-8000-000000000002',
      auctionId: AUCTION,
      squadCompletedAt: null as Date | null,
      squadCompletionSource: null as string | null,
    },
  ];

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ id: AUCTION }]),

    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn(),
    },

    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(players),
      updateMany: vi.fn(),
    },

    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(teams),
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(
      async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
    ),
  };

  const execute = (id = AUCTION) =>
    recoverFreshSquadExhaustion(
      prisma as unknown as Parameters<
        typeof recoverFreshSquadExhaustion
      >[0],
      id,
    );

  return {
    auction,
    players,
    teams,
    tx,
    prisma,
    execute,
  };
}

describe('Restart-safe Fresh Squad exhaustion detection', () => {
  it('rejects invalid auction identifiers', async () => {
    const f = fixture();

    await expect(f.execute('invalid')).rejects.toThrow();

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uses serializable transactions', async () => {
    const f = fixture();

    await f.execute();

    expect(f.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('locks the parent before reading persisted state', async () => {
    const f = fixture();

    await f.execute();

    expect(
      f.tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.auction.findUnique.mock.invocationCallOrder[0],
    );
  });

  it('ignores a missing auction', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([]);

    expect(await f.execute()).toEqual({
      kind: 'UNCHANGED',
      auctionId: AUCTION,
    });
  });

  it('rejects an inconsistent lock result', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([{ id: 'wrong' }]);

    await expect(f.execute()).rejects.toThrow();
  });

  it.each([
    ['format', null],
    ['format', 'OFFICIAL_RETENTION'],
    ['mode', 'CUSTOM'],
    ['status', 'PAUSED'],
    ['status', 'COMPLETED'],
    ['phase', 'SET_PREPARATION'],
    ['phase', 'FINAL_REVIEW'],
  ])('ignores ineligible auction state %s=%s',
    async (field, value) => {
      const f = fixture();

      Object.assign(f.auction, { [field]: value });

      expect((await f.execute()).kind).toBe('UNCHANGED');

      expect(f.tx.auctionPlayer.findMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    'emergencyPausedAt',
    'emergencyPauseRemainingMs',
    'emergencyPausePhase',
    'emergencyPausePlayerId',
    'finalReviewStartedAt',
    'finalReviewEndsAt',
  ])('rejects inconsistent lifecycle metadata %s',
    async (field) => {
      const f = fixture();

      Object.assign(f.auction, { [field]: 'invalid' });

      await expect(f.execute()).rejects.toThrow();
    },
  );

  it('requires a finalized queue', async () => {
    const f = fixture();

    Object.assign(f.auction, { queueFinalizedAt: null });

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects a future queue finalization timestamp', async () => {
    const f = fixture();

    f.auction.queueFinalizedAt =
      new Date(Date.now() + 60000);

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects missing inventory', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockResolvedValue([]);

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects duplicate player inventory', async () => {
    const f = fixture();

    f.players[1].id = f.players[0].id;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects cross-auction player inventory', async () => {
    const f = fixture();

    f.players[1].auctionId = 'wrong';

    await expect(f.execute()).rejects.toThrow();
  });

  it.each(['LIVE', 'QUEUED'])(
    'does not report exhaustion with a %s player',
    async (status) => {
      const f = fixture();

      f.players[1].status = status;

      expect((await f.execute()).kind).toBe('UNCHANGED');
    },
  );

  it('rejects unexpected terminal inventory', async () => {
    const f = fixture();

    f.players[1].status = 'NOT_AUCTIONED';

    await expect(f.execute()).rejects.toThrow();
  });

  it('requires at least two participating teams', async () => {
    const f = fixture();

    f.tx.auctionTeam.findMany.mockResolvedValue([
      f.teams[0],
    ]);

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects duplicate teams', async () => {
    const f = fixture();

    f.teams[1].id = f.teams[0].id;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects cross-auction teams', async () => {
    const f = fixture();

    f.teams[1].auctionId = 'wrong';

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects incomplete squad completion metadata', async () => {
    const f = fixture();

    f.teams[0].squadCompletedAt = new Date();

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects an invalid squad completion source', async () => {
    const f = fixture();

    f.teams[0].squadCompletedAt = new Date();
    f.teams[0].squadCompletionSource = 'INVALID';

    await expect(f.execute()).rejects.toThrow();
  });

  it('reports final review recovery when all teams completed',
    async () => {
      const f = fixture();

      for (const team of f.teams) {
        team.squadCompletedAt = new Date();
        team.squadCompletionSource = 'DECLARE';
      }

      expect(await f.execute()).toMatchObject({
        kind: 'FINAL_REVIEW_REQUIRED',
        totalTeamCount: 2,
        completedTeamCount: 2,
      });
    },
  );

  it('requires eligibility evaluation for unsold inventory',
    async () => {
      const f = fixture();

      expect(await f.execute()).toEqual({
        kind: 'REAUCTION_ELIGIBILITY_REQUIRED',
        auctionId: AUCTION,
        totalTeamCount: 2,
        completedTeamCount: 0,
        unsoldPlayerCount: 1,
      });
    },
  );

  it('reports incomplete squads when no unsold players remain',
    async () => {
      const f = fixture();

      f.players[1].status = 'SOLD';

      expect(await f.execute()).toMatchObject({
        kind: 'INCOMPLETE_SQUADS',
        unsoldPlayerCount: 0,
      });
    },
  );

  it('derives the same result across independent instances',
    async () => {
      const first = fixture();
      const restarted = fixture();

      expect(await first.execute())
        .toEqual(await restarted.execute());
    },
  );

  it('never changes auction, player or team state', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
    expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  });
});

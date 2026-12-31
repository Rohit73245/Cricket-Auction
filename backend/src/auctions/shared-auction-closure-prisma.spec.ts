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
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readOfficialFreshSquadClosureState,
} from './shared-auction-closure-state.js';

import {
  verifyOfficialFreshSquadClosurePool,
} from './shared-auction-closure-pool.js';

import {
  closeAuthorizedFreshSquadAuction,
  closeExpiredFreshSquadAuction,
} from './shared-auction-closure-prisma.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./shared-auction-closure-state.js', () => ({
  readOfficialFreshSquadClosureState: vi.fn(),
}));

vi.mock('./shared-auction-closure-pool.js', () => ({
  verifyOfficialFreshSquadClosurePool: vi.fn(),
}));

const ID =
  '10000000-0000-4000-8000-000000000001';

const HOST =
  '10000000-0000-4000-8000-000000000002';

const SESSION =
  '10000000-0000-4000-8000-000000000003';

const START = Date.parse(
  '2025-01-01T12:00:00.000Z',
);

const END = START + 60000;

const date = (offset: number) =>
  new Date(START + offset);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

function fixture() {
  const authenticated = {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(
        (END + 120000) / 1000,
      ),
    },
  };

  const actor = {
    userId: HOST,
    sessionId: SESSION,
    sessionExpiresAt: END + 120000,
    emailVerified: true,
    auctionId: ID,
    permission: 'CONTROL',
    teamId: null as string | null,
  };

  const auction = {
    id: ID,
    hostUserId: HOST,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'FINAL_REVIEW',
    queueMode: 'ALL_PLAYERS',
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    leagueRulesId: null,
    configurationLockedAt: date(-300000),
    queueFinalizedAt: date(-250000),
    finalReviewStartedAt: date(0),
    finalReviewEndsAt: date(60000),
    preparationEndsAt: null,
    currentSetNumber: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
  };

  const state = {
    auctionId: ID,
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    trigger: 'HOST_REQUEST',
    finalReviewStartedAt: date(0).toISOString(),
    finalReviewEndsAt: date(60000).toISOString(),
    totalTeamCount: 2,
    totalPlayerCount: 4,
    soldPlayerIds: ['row-1', 'row-2'],
    unsoldPlayerIds: ['row-3'],
    unpresentedPlayerIds: ['row-4'],
    squads: [
      { teamId: 'team-a' },
      { teamId: 'team-b' },
    ],
  };

  const pool = {
    auctionId: ID,
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    queueMode: 'ALL_PLAYERS',
    playerCount: 4,
    expectedPlayerIds: [
      'player-1',
      'player-2',
      'player-3',
      'player-4',
    ],
  };

  const players: Array<{
    id: string;
    playerId: string;
    auctionId: string;
    status: string;
    teamId: string | null;
    soldPrice: string | null;
    biddingStartedAt: Date | null;
    biddingEndsAt: Date | null;
    completedAt: Date | null;
  }> = [
    {
      id: 'row-1',
      playerId: 'player-1',
      auctionId: ID,
      status: 'SOLD',
      teamId: 'team-a',
      soldPrice: '20.00',
      biddingStartedAt: date(-200000),
      biddingEndsAt: date(-170000),
      completedAt: date(-169999),
    },
    {
      id: 'row-2',
      playerId: 'player-2',
      auctionId: ID,
      status: 'SOLD',
      teamId: 'team-b',
      soldPrice: '30.00',
      biddingStartedAt: date(-160000),
      biddingEndsAt: date(-130000),
      completedAt: date(-129999),
    },
    {
      id: 'row-3',
      playerId: 'player-3',
      auctionId: ID,
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
      biddingStartedAt: date(-120000),
      biddingEndsAt: date(-90000),
      completedAt: date(-89999),
    },
    {
      id: 'row-4',
      playerId: 'player-4',
      auctionId: ID,
      status: 'QUEUED',
      teamId: null,
      soldPrice: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    },
  ];

  const asState = () =>
    state as unknown as Awaited<
      ReturnType<
        typeof readOfficialFreshSquadClosureState
      >
    >;

  const asPool = () =>
    pool as unknown as Awaited<
      ReturnType<
        typeof verifyOfficialFreshSquadClosurePool
      >
    >;

  vi.mocked(
    authorizeAuctionTransaction,
  ).mockReset().mockResolvedValue(
    actor as unknown as AuthorizedAuctionActor,
  );

  vi.mocked(
    readOfficialFreshSquadClosureState,
  ).mockReset().mockResolvedValue(asState());

  vi.mocked(
    verifyOfficialFreshSquadClosurePool,
  ).mockReset().mockResolvedValue(asPool());

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([
      { id: ID },
    ]),

    auction: {
      findUnique: vi.fn(async () => ({
        ...auction,
      })),
      updateMany: vi.fn(async (
        request: {
          data: {
            status: string;
            phase: string;
          };
        },
      ) => {
        auction.status = request.data.status;
        auction.phase = request.data.phase;

        return { count: 1 };
      }),
    },

    auctionPlayer: {
      findMany: vi.fn(async () =>
        players.map(row => ({ ...row })),
      ),

      updateMany: vi.fn(async (
        request: {
          where: {
            id: {
              in: readonly string[];
            };
          };
          data: {
            status: string;
          };
        },
      ) => {
        let count = 0;

        for (const row of players) {
          if (
            request.where.id.in.includes(row.id) &&
            row.status === 'QUEUED'
          ) {
            row.status = request.data.status;
            count++;
          }
        }

        return { count };
      }),
    },

    bid: {
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },

    auctionTeam: {
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };

  const transaction =
    tx as unknown as Prisma.TransactionClient;

  const accounting = {
    commits: 0,
    rollbacks: 0,
  };

  // This harness models transaction rollback in memory.
  // Real PostgreSQL rollback is tested separately.
  const prisma = {
    $transaction: vi.fn(async (
      callback: (
        transaction: Prisma.TransactionClient,
      ) => Promise<unknown>,
      _options?: unknown,
    ) => {
      const beforeAuction = structuredClone(auction);

      const beforePlayers = structuredClone(players);

      try {
        const result = await callback(transaction);

        accounting.commits++;

        return result;
      } catch (error) {
        Object.assign(auction, beforeAuction);

        players.splice(
          0,
          players.length,
          ...beforePlayers,
        );

        accounting.rollbacks++;

        throw error;
      }
    }),
  };

  const client =
    prisma as unknown as Pick<
      PrismaClient,
      '$transaction'
    >;

  const auth =
    authenticated as unknown as AuthenticatedSession;

  const host = () =>
    closeAuthorizedFreshSquadAuction(
      client,
      auth,
      ID,
    );

  const automatic = (now = END) => {
    state.trigger = 'AUTOMATIC';
    vi.setSystemTime(now);

    return closeExpiredFreshSquadAuction(
      client,
      ID,
    );
  };

  return {
    actor,
    auth,
    authenticated,
    auction,
    state,
    pool,
    players,
    tx,
    transaction,
    prisma,
    client,
    accounting,
    asState,
    asPool,
    host,
    automatic,
  };
}

describe('Atomic Fresh Squad final auction closure', () => {
  it('closes an authorized auction before the deadline', async () => {
    const f = fixture();

    const result = await f.host();

    expect(result).toEqual({
      auctionId: ID,
      trigger: 'HOST_REQUEST',
      status: 'COMPLETED',
      phase: 'FINISHED',
      finalReviewStartedAt: date(0).toISOString(),
      finalReviewEndsAt: date(60000).toISOString(),
      totalTeamCount: 2,
      totalPlayerCount: 4,
      soldCount: 2,
      unsoldCount: 1,
      notAuctionedCount: 1,
    });

    expect(f.accounting.commits).toBe(1);
    expect(f.accounting.rollbacks).toBe(0);
  });

  it('uses existing CONTROL authorization', async () => {
    const f = fixture();

    await f.host();

    expect(
      authorizeAuctionTransaction,
    ).toHaveBeenCalledExactlyOnceWith(
      f.transaction,
      f.auth,
      {
        auctionId: ID,
        permission: 'CONTROL',
      },
    );
  });

  it('uses one serializable transaction', async () => {
    const f = fixture();

    await f.host();

    expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(f.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('uses both verified integrity gates in the same transaction', async () => {
    const f = fixture();

    await f.host();

    for (const reader of [
      readOfficialFreshSquadClosureState,
      verifyOfficialFreshSquadClosurePool,
    ]) {
      expect(reader).toHaveBeenCalledExactlyOnceWith(
        f.transaction,
        ID,
        'HOST_REQUEST',
        new Date(START),
      );
    }
  });

  it('classifies only verified unpresented players', async () => {
    const f = fixture();

    await f.host();

    expect(
      f.tx.auctionPlayer.updateMany,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        auctionId: ID,
        id: { in: ['row-4'] },
        status: 'QUEUED',
        teamId: null,
        soldPrice: null,
        biddingStartedAt: null,
        biddingEndsAt: null,
        completedAt: null,
      },
      data: {
        status: 'NOT_AUCTIONED',
      },
    });

    expect(f.players.map(row => row.status)).toEqual([
      'SOLD',
      'SOLD',
      'UNSOLD',
      'NOT_AUCTIONED',
    ]);
  });

  it('preserves all existing sales and bidding history', async () => {
    const f = fixture();

    const before = structuredClone(
      f.players.slice(0, 3),
    );

    await f.host();

    expect(f.players.slice(0, 3)).toEqual(before);

    expect(f.players[3].completedAt).toBeNull();
    expect(f.players[3].biddingStartedAt).toBeNull();
    expect(f.players[3].biddingEndsAt).toBeNull();
  });

  it('never edits bids or team purses', async () => {
    const f = fixture();

    await f.host();

    expect(f.tx.bid.updateMany).not.toHaveBeenCalled();
    expect(f.tx.bid.deleteMany).not.toHaveBeenCalled();

    expect(
      f.tx.auctionTeam.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.auctionTeam.deleteMany,
    ).not.toHaveBeenCalled();
  });

  it('performs the exact parent closure update', async () => {
    const f = fixture();

    await f.host();

    expect(
      f.tx.auction.updateMany,
    ).toHaveBeenCalledExactlyOnceWith({
      where: expect.objectContaining({
        id: ID,
        hostUserId: HOST,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'ACTIVE',
        phase: 'FINAL_REVIEW',
        finalReviewStartedAt: date(0),
        finalReviewEndsAt: date(60000),
        emergencyPausedAt: null,
      }),
      data: {
        status: 'COMPLETED',
        phase: 'FINISHED',
      },
    });
  });

  it('closes without rewriting players when none remain queued', async () => {
    const f = fixture();

    f.state.unpresentedPlayerIds.length = 0;
    f.state.totalPlayerCount = 3;

    f.pool.playerCount = 3;
    f.pool.expectedPlayerIds.pop();

    f.players.pop();

    const result = await f.host();

    expect(result.notAuctionedCount).toBe(0);

    expect(
      f.tx.auctionPlayer.updateMany,
    ).not.toHaveBeenCalled();

    expect(f.auction.status).toBe('COMPLETED');
  });

  it('automatically closes at the exact deadline without host authentication', async () => {
    const f = fixture();

    f.actor.sessionExpiresAt = 0;
    f.authenticated.identity.expiresAt = 0;

    const result = await f.automatic();

    expect(result.trigger).toBe('AUTOMATIC');

    expect(
      authorizeAuctionTransaction,
    ).not.toHaveBeenCalled();

    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);

    const args = f.tx.$queryRaw.mock.calls[0] as unknown[];

    expect(
      String(args[0]),
    ).toContain('FOR UPDATE');

    expect(f.accounting.commits).toBe(1);
  });

  it('automatically closes after the deadline', async () => {
    const f = fixture();

    await expect(
      f.automatic(END + 60000),
    ).resolves.toBeDefined();
  });

  it('rejects automatic closure one millisecond early', async () => {
    const f = fixture();

    await expect(
      f.automatic(END - 1),
    ).rejects.toThrow('deadline has not elapsed');

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects duplicate closure after completion', async () => {
    const f = fixture();

    await f.host();

    await expect(f.host()).rejects.toThrow();

    expect(f.tx.auction.updateMany).toHaveBeenCalledTimes(1);

    expect(f.accounting.commits).toBe(1);
    expect(f.auction.status).toBe('COMPLETED');
  });

  it('rejects invalid host auction identity before a transaction', async () => {
    const f = fixture();

    await expect(
      closeAuthorizedFreshSquadAuction(
        f.client,
        f.auth,
        'invalid-id',
      ),
    ).rejects.toThrow();

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid automatic auction identity before a transaction', async () => {
    const f = fixture();

    await expect(
      closeExpiredFreshSquadAuction(
        f.client,
        'invalid-id',
      ),
    ).rejects.toThrow();

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an unavailable parent lock', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([]);

    await expect(f.automatic()).rejects.toThrow(
      'parent lock unavailable',
    );

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a parent lock for another auction', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([
      { id: 'different-id' },
    ]);

    await expect(f.automatic()).rejects.toThrow();
  });

  it('propagates authorization failure without mutations', async () => {
    const f = fixture();

    vi.mocked(
      authorizeAuctionTransaction,
    ).mockRejectedValueOnce(
      new Error('Authorization denied'),
    );

    await expect(f.host()).rejects.toThrow(
      'Authorization denied',
    );

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();
    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects failure of the closure integrity reader', async () => {
    const f = fixture();

    vi.mocked(
      readOfficialFreshSquadClosureState,
    ).mockRejectedValueOnce(
      new Error('Corrupted squad'),
    );

    await expect(f.host()).rejects.toThrow(
      'Corrupted squad',
    );

    expect(
      verifyOfficialFreshSquadClosurePool,
    ).not.toHaveBeenCalled();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects failure of independent pool verification', async () => {
    const f = fixture();

    vi.mocked(
      verifyOfficialFreshSquadClosurePool,
    ).mockRejectedValueOnce(
      new Error('Incomplete player pool'),
    );

    await expect(f.host()).rejects.toThrow(
      'Incomplete player pool',
    );

    expect(
      f.tx.auctionPlayer.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rolls back when player classification count is incorrect', async () => {
    const f = fixture();

    f.tx.auctionPlayer.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(f.host()).rejects.toThrow(
      'incomplete unpresented player classification',
    );

    expect(f.auction.status).toBe('ACTIVE');
    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rolls back classified players when parent update fails', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(f.host()).rejects.toThrow(
      'conditional final closure update failed',
    );

    expect(f.auction.status).toBe('ACTIVE');
    expect(f.auction.phase).toBe('FINAL_REVIEW');
    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rolls back on a database update exception', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockRejectedValueOnce(
      new Error('Write failed'),
    );

    await expect(f.host()).rejects.toThrow('Write failed');

    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rolls back on final parent verification failure', async () => {
    const f = fixture();

    f.tx.auction.findUnique
      .mockResolvedValueOnce({ ...f.auction })
      .mockResolvedValueOnce({ ...f.auction });

    await expect(f.host()).rejects.toThrow(
      'persisted auction closure verification failed',
    );

    expect(f.auction.status).toBe('ACTIVE');
    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rolls back on final player classification mismatch', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockImplementationOnce(
      async () => f.players.map(row => ({
        ...row,
        status: row.id === 'row-4'
          ? 'QUEUED'
          : row.status,
      })),
    );

    await expect(f.host()).rejects.toThrow(
      'persisted final player classification mismatch',
    );

    expect(f.auction.status).toBe('ACTIVE');
    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rolls back if an unpresented player acquires bidding history', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockImplementationOnce(
      async () => f.players.map(row => ({
        ...row,
        completedAt: row.id === 'row-4'
          ? date(0)
          : row.completedAt,
      })),
    );

    await expect(f.host()).rejects.toThrow(
      'unpresented player acquired auction history',
    );

    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rolls back on an incomplete final inventory', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockImplementationOnce(
      async () => f.players.slice(0, 3),
    );

    await expect(f.host()).rejects.toThrow(
      'persisted final inventory count mismatch',
    );

    expect(f.accounting.rollbacks).toBe(1);
  });

  it('rejects host authority expiring during integrity validation', async () => {
    const f = fixture();

    vi.mocked(
      readOfficialFreshSquadClosureState,
    ).mockImplementationOnce(async () => {
      vi.setSystemTime(f.actor.sessionExpiresAt);
      return f.asState();
    });

    await expect(f.host()).rejects.toThrow(
      'valid host authority',
    );

    expect(
      f.tx.auctionPlayer.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rolls back when host authority expires before commit', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockImplementationOnce(
      async () => {
        vi.setSystemTime(f.actor.sessionExpiresAt);

        return f.players.map(row => ({ ...row }));
      },
    );

    await expect(f.host()).rejects.toThrow(
      'valid host authority',
    );

    expect(f.auction.status).toBe('ACTIVE');
    expect(f.players[3].status).toBe('QUEUED');
    expect(f.accounting.rollbacks).toBe(1);
  });

  type Fixture = ReturnType<typeof fixture>;

  const invalidStates: ReadonlyArray<
    [string, (f: Fixture) => void]
  > = [
    ['incorrect authorization permission', f => {
      f.actor.permission = 'WATCH';
    }],
    ['different authorized auction', f => {
      f.actor.auctionId = 'different-auction';
    }],
    ['unexpected team authority', f => {
      f.actor.teamId = 'team-a';
    }],
    ['unverified actor', f => {
      f.actor.emailVerified = false;
    }],
    ['different authenticated user', f => {
      f.actor.userId = 'different-user';
    }],
    ['different session identity', f => {
      f.actor.sessionId = 'different-session';
    }],
    ['expired session', f => {
      f.actor.sessionExpiresAt = START;
    }],
    ['expired access token', f => {
      f.authenticated.identity.expiresAt =
        Math.floor(START / 1000);
    }],
    ['different persisted host', f => {
      f.auction.hostUserId = 'another-host';
    }],
    ['paused auction', f => {
      f.auction.status = 'PAUSED';
    }],
    ['completed auction', f => {
      f.auction.status = 'COMPLETED';
    }],
    ['incorrect phase', f => {
      f.auction.phase = 'BIDDING';
    }],
    ['inconsistent state auction identity', f => {
      f.state.auctionId = 'different-auction';
    }],
    ['inconsistent pool auction identity', f => {
      f.pool.auctionId = 'different-auction';
    }],
    ['inconsistent state dataset', f => {
      f.state.datasetId = 'foreign-dataset';
    }],
    ['inconsistent pool dataset', f => {
      f.pool.datasetId = 'foreign-dataset';
    }],
    ['inconsistent state rulebook', f => {
      f.state.rulebookId = 'foreign-rulebook';
    }],
    ['inconsistent pool rulebook', f => {
      f.pool.rulebookId = 'foreign-rulebook';
    }],
    ['inconsistent queue mode', f => {
      f.pool.queueMode = 'SET_WISE';
    }],
    ['inconsistent trigger', f => {
      f.state.trigger = 'AUTOMATIC';
    }],
    ['inconsistent review start', f => {
      f.state.finalReviewStartedAt =
        date(-1).toISOString();
    }],
    ['inconsistent review deadline', f => {
      f.state.finalReviewEndsAt =
        date(60001).toISOString();
    }],
    ['incorrect verified player count', f => {
      f.pool.playerCount = 3;
    }],
    ['duplicate expected player identity', f => {
      f.pool.expectedPlayerIds[1] =
        f.pool.expectedPlayerIds[0];
    }],
    ['incorrect verified squad count', f => {
      f.state.totalTeamCount = 3;
    }],
    ['duplicate player classification', f => {
      f.state.unpresentedPlayerIds = ['row-1'];
    }],
    ['missing terminal player classification', f => {
      f.state.unpresentedPlayerIds = [];
    }],
    ['invalid terminal player identity', f => {
      f.state.unpresentedPlayerIds = [''];
    }],
  ];

  it.each(invalidStates)(
    'rejects %s before any closure update',
    async (_name, corrupt) => {
      const f = fixture();

      corrupt(f);

      await expect(f.host()).rejects.toThrow();

      expect(
        f.tx.auctionPlayer.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.auction.updateMany,
      ).not.toHaveBeenCalled();
    },
  );
});

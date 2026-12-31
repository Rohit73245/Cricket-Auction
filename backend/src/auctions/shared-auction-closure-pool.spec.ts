import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundFinalReviewFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  verifyOfficialFreshSquadClosurePool,
} from './shared-auction-closure-pool.js';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFinalReviewFreshSquadSnapshots: vi.fn(),
}));

vi.mock('./fresh-squad-initialization-plan.js', () => ({
  buildFreshSquadInitializationPlan: vi.fn(),
}));

const ID =
  '10000000-0000-4000-8000-000000000001';

const START = Date.parse('2025-01-01T12:00:00Z');

const date = (offset: number) =>
  new Date(START + offset);

function fixture() {
  const auction = {
    id: ID,
    status: 'ACTIVE',
    phase: 'FINAL_REVIEW',
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    rulebookId: 'rulebook-1',
    datasetId: 'dataset-1',
    leagueRulesId: null,
    queueMode: 'ALL_PLAYERS',
    excludedPlayerIds: ['player-3'] as unknown,
    configurationLockedAt: date(-300000),
    queueFinalizedAt: date(-250000),
    finalReviewStartedAt: date(0),
    finalReviewEndsAt: date(60000),
    currentSetNumber: null,
    preparationEndsAt: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
  };

  const snapshot = {
    dataset: { id: 'dataset-1' },
    rulebook: { id: 'rulebook-1' },
    players: [
      { playerId: 'player-1' },
      { playerId: 'player-2' },
      { playerId: 'player-3' },
    ],
  };

  const baseline = {
    datasetId: 'dataset-1',
    queueMode: 'ALL_PLAYERS',
    playerCount: 2,
    players: [
      {
        playerId: 'player-1',
        queueOrder: 1,
        basePrice: '20.00',
        officialSerial: 1 as number | null,
        setNumber: null as number | null,
        setCode: null as string | null,
        setAssignmentSource: null as string | null,
        status: 'QUEUED',
        teamId: null,
        soldPrice: null,
      },
      {
        playerId: 'player-2',
        queueOrder: 2,
        basePrice: '30.00',
        officialSerial: 2 as number | null,
        setNumber: null as number | null,
        setCode: null as string | null,
        setAssignmentSource: null as string | null,
        status: 'QUEUED',
        teamId: null,
        soldPrice: null,
      },
    ],
  };

  const actual = baseline.players.map(
    (row, index) => ({
      ...row,
      id: `auction-player-${index + 1}`,
      auctionId: ID,
      queueOrder: 2 - index,
      basePrice: new Prisma.Decimal(row.basePrice),
      status: index === 0 ? 'SOLD' : 'QUEUED',
      teamId: index === 0 ? 'team-a' : null,
      soldPrice: index === 0
        ? new Prisma.Decimal('25.00')
        : null,
    }),
  );

  const allocations = baseline.players.map(row => ({
    auctionId: ID,
    playerId: row.playerId,
    allocationType: 'AUCTION_POOL',
  }));

  vi.mocked(
    loadBoundFinalReviewFreshSquadSnapshots,
  ).mockReset().mockResolvedValue(
    snapshot as unknown as Awaited<
      ReturnType<
        typeof loadBoundFinalReviewFreshSquadSnapshots
      >
    >,
  );

  vi.mocked(
    buildFreshSquadInitializationPlan,
  ).mockReset().mockReturnValue(
    baseline as unknown as ReturnType<
      typeof buildFreshSquadInitializationPlan
    >,
  );

  const tx = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn(),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(actual),
      updateMany: vi.fn(),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue(allocations),
      updateMany: vi.fn(),
    },
  };

  const transaction =
    tx as unknown as Prisma.TransactionClient;

  const read = () =>
    verifyOfficialFreshSquadClosurePool(
      transaction,
      ID,
      'HOST_REQUEST',
      new Date(START),
    );

  return {
    auction,
    snapshot,
    baseline,
    actual,
    allocations,
    tx,
    transaction,
    read,
  };
}

describe('Independent Fresh Squad closure pool verification', () => {
  it('reconstructs inventory using bound data and locked exclusions', async () => {
    const f = fixture();

    const result = await f.read();

    expect(
      buildFreshSquadInitializationPlan,
    ).toHaveBeenCalledExactlyOnceWith({
      datasetId: 'dataset-1',
      datasetPlayers: f.snapshot.players,
      excludedPlayerIds: ['player-3'],
      queueMode: 'ALL_PLAYERS',
    });

    expect(result.expectedPlayerIds).toEqual([
      'player-1',
      'player-2',
    ]);

    expect(result.playerCount).toBe(2);
  });

  it('accepts randomized finalized queue positions', async () => {
    const f = fixture();

    expect(f.actual[0].queueOrder).toBe(2);
    expect(f.actual[1].queueOrder).toBe(1);

    await expect(f.read()).resolves.toBeDefined();
  });

  it('preserves previously settled player status', async () => {
    const f = fixture();

    await f.read();

    expect(f.actual[0].status).toBe('SOLD');
    expect(f.actual[1].status).toBe('QUEUED');
  });

  it('returns immutable expected identities', async () => {
    const result = await fixture().read();

    expect(Object.isFrozen(result)).toBe(true);

    expect(
      Object.isFrozen(result.expectedPlayerIds),
    ).toBe(true);
  });

  it('performs no writes', async () => {
    const f = fixture();

    await f.read();

    expect(
      f.tx.auction.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.auctionPlayer.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.auctionPlayerAllocation.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('accepts matching set-wise metadata', async () => {
    const f = fixture();

    f.auction.queueMode = 'SET_WISE';
    f.baseline.queueMode = 'SET_WISE';

    for (const row of [
      ...f.baseline.players,
      ...f.actual,
    ]) {
      row.setNumber = 1;
      row.setCode = 'SET-1';
      row.setAssignmentSource = 'OFFICIAL';
    }

    await expect(f.read()).resolves.toBeDefined();
  });

  it('propagates snapshot verification failures', async () => {
    const f = fixture();

    vi.mocked(
      loadBoundFinalReviewFreshSquadSnapshots,
    ).mockRejectedValueOnce(
      new Error('Snapshot digest mismatch'),
    );

    await expect(f.read()).rejects.toThrow(
      'Snapshot digest mismatch',
    );

    expect(
      buildFreshSquadInitializationPlan,
    ).not.toHaveBeenCalled();
  });

  it('propagates independent reconstruction failures', async () => {
    const f = fixture();

    vi.mocked(
      buildFreshSquadInitializationPlan,
    ).mockImplementationOnce(() => {
      throw new Error('Invalid official player pool');
    });

    await expect(f.read()).rejects.toThrow(
      'Invalid official player pool',
    );

    expect(
      f.tx.auctionPlayer.findMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects premature automatic closure', async () => {
    const f = fixture();

    await expect(
      verifyOfficialFreshSquadClosurePool(
        f.transaction,
        ID,
        'AUTOMATIC',
        date(59999),
      ),
    ).rejects.toThrow('deadline has not elapsed');
  });

  it('permits automatic closure at the deadline', async () => {
    const f = fixture();

    await expect(
      verifyOfficialFreshSquadClosurePool(
        f.transaction,
        ID,
        'AUTOMATIC',
        date(60000),
      ),
    ).resolves.toBeDefined();
  });

  type Fixture = ReturnType<typeof fixture>;

  const corruptions: ReadonlyArray<
    [string, (f: Fixture) => void]
  > = [
    ['incorrect dataset binding', f => {
      f.auction.datasetId = 'foreign-dataset';
    }],
    ['incorrect rulebook binding', f => {
      f.auction.rulebookId = 'foreign-rulebook';
    }],
    ['unsupported queue mode', f => {
      f.auction.queueMode = 'UNKNOWN';
    }],
    ['incorrect auction status', f => {
      f.auction.status = 'COMPLETED';
    }],
    ['incorrect auction phase', f => {
      f.auction.phase = 'BIDDING';
    }],
    ['missing locked exclusions', f => {
      f.auction.excludedPlayerIds = null;
    }],
    ['non-array locked exclusions', f => {
      f.auction.excludedPlayerIds = 'player-3';
    }],
    ['duplicate exclusions', f => {
      f.auction.excludedPlayerIds = [
        'player-3',
        'player-3',
      ];
    }],
    ['invalid exclusion identity', f => {
      f.auction.excludedPlayerIds = [''];
    }],
    ['wrong reconstructed dataset', f => {
      f.baseline.datasetId = 'foreign-dataset';
    }],
    ['wrong reconstructed queue mode', f => {
      f.baseline.queueMode = 'SET_WISE';
    }],
    ['empty reconstructed pool', f => {
      f.baseline.playerCount = 0;
      f.baseline.players.length = 0;
    }],
    ['incorrect reconstructed count', f => {
      f.baseline.playerCount = 3;
    }],
    ['duplicate reconstructed identity', f => {
      f.baseline.players[1].playerId = 'player-1';
    }],
    ['excluded player restored by planner', f => {
      f.baseline.players[1].playerId = 'player-3';
    }],
    ['missing expected player', f => {
      f.actual.pop();
    }],
    ['missing matching allocation', f => {
      f.allocations.pop();
    }],
    ['player and allocation both missing', f => {
      f.actual.pop();
      f.allocations.pop();
    }],
    ['excluded player replaces valid player', f => {
      f.actual[1].playerId = 'player-3';
      f.allocations[1].playerId = 'player-3';
    }],
    ['unexpected extra player', f => {
      f.actual.push({
        ...f.actual[0],
        id: 'extra-row',
        playerId: 'extra-player',
      });
    }],
    ['duplicate persistent player ID', f => {
      f.actual[1].id = f.actual[0].id;
    }],
    ['duplicate underlying player ID', f => {
      f.actual[1].playerId = f.actual[0].playerId;
    }],
    ['foreign auction player', f => {
      f.actual[0].auctionId = 'foreign-auction';
    }],
    ['foreign auction allocation', f => {
      f.allocations[0].auctionId = 'foreign-auction';
    }],
    ['duplicate player allocation', f => {
      f.allocations[1].playerId =
        f.allocations[0].playerId;
    }],
    ['incorrect allocation type', f => {
      f.allocations[0].allocationType = 'RETAINED';
    }],
    ['incorrect immutable base price', f => {
      f.actual[0].basePrice =
        new Prisma.Decimal('20.01');
    }],
    ['incorrect immutable official serial', f => {
      f.actual[0].officialSerial = 999;
    }],
    ['incorrect immutable set number', f => {
      f.actual[0].setNumber = 1;
    }],
    ['incorrect immutable set code', f => {
      f.actual[0].setCode = 'OTHER';
    }],
    ['incorrect immutable set assignment', f => {
      f.actual[0].setAssignmentSource = 'MOCK_RETAINED';
    }],
    ['duplicate queue position', f => {
      f.actual[0].queueOrder = f.actual[1].queueOrder;
    }],
    ['zero queue position', f => {
      f.actual[0].queueOrder = 0;
    }],
    ['out-of-range queue position', f => {
      f.actual[0].queueOrder = 3;
    }],
    ['fractional queue position', f => {
      f.actual[0].queueOrder = 1.5;
    }],
  ];

  it.each(corruptions)(
    'rejects %s',
    async (_name, corrupt) => {
      const f = fixture();

      corrupt(f);

      await expect(f.read()).rejects.toThrow();
    },
  );
});

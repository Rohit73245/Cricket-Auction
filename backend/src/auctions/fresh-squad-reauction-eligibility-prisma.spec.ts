import { reconcileFreshSquadReauctionAccounting } from './fresh-squad-reauction-accounting.policy.js';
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

import type {
  SharedAuctionRules,
} from './shared-auction-rules.js';

const mocks = vi.hoisted(() => ({
  snapshots: vi.fn(),
  normalize: vi.fn(),
  initialization: vi.fn(),
  history: vi.fn(),
  pausedHistory: vi.fn(),
  pausedSnapshots: vi.fn(),
  finalReviewSnapshots: vi.fn(),
}));

vi.mock('./fresh-squad-reauction-history-prisma.js', () => ({
  readLockedCompletedReauctionHistory: mocks.history,
  readLockedPausedReauctionHistory: mocks.pausedHistory,
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundLiveFreshSquadSnapshots: mocks.snapshots,
  loadBoundPausedFreshSquadSnapshots: mocks.pausedSnapshots,
  loadBoundFinalReviewFreshSquadSnapshots: mocks.finalReviewSnapshots,
}));

vi.mock('./fresh-squad-initialization-plan.js', () => ({
  buildFreshSquadInitializationPlan: mocks.initialization,
}));

vi.mock('./shared-auction-rules.js', async importOriginal => {
  const actual = await importOriginal<
    typeof import('./shared-auction-rules.js')
  >();

  return {
    ...actual,
    normalizeSharedAuctionRules: mocks.normalize,
  };
});

import {
  readLockedFreshSquadReauctionEligibility,
  readLockedPausedFreshSquadReauctionEligibility,
  readLockedFinalReviewReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

const id = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const auctionId = id(100);

const rules: SharedAuctionRules = {
  currency: 'INR',
  teamPurse: 100000n,
  minimumSquadSize: 2,
  maximumSquadSize: 4,
  maximumOverseasPlayers: 1,
  bidMode: 'FIXED_EXACT',
  bidTiers: [{ below: 10000n, increment: 100n }],
  aboveLastTierIncrement: 200n,
};

const money = (value: string) =>
  new Prisma.Decimal(value);

const date = (offset: number) =>
  new Date(Date.now() - 600000 + offset);

function fixture() {
  const auction = {
    id: auctionId,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    queueMode: 'ALL_PLAYERS',
    excludedPlayerIds: [] as string[],
    selectedTeams: ['TEAM10', 'TEAM11'],
    configurationLockedAt: date(1000),
    queueFinalizedAt: date(2000),
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
    preparationEndsAt: null,
  };

  const players = [1, 2, 3].map(n => ({
    id: id(n),
    auctionId,
    playerId: id(n + 20),
    queueOrder: n,
    officialSerial: n,
    setNumber: null as number | null,
    setCode: null as string | null,
    setAssignmentSource: null as string | null,
    status: 'UNSOLD',
    basePrice: money('100.00'),
    teamId: null as string | null,
    soldPrice: null as ReturnType<typeof money> | null,
    biddingStartedAt: date(3000 + n * 40000),
    biddingEndsAt: date(33000 + n * 40000),
    completedAt: date(34000 + n * 40000),
  }));

  const allocations = players.map(row => ({
    auctionId,
    playerId: row.playerId,
    allocationType: 'AUCTION_POOL',
  }));

  const teams = [10, 11].map(n => ({
    id: id(n),
    auctionId,
    ownerUserId: id(n + 40),
    teamCode: `TEAM${n}`,
    totalPurse: money('1000.00'),
    remainingPurse: money('1000.00'),
    retentionDeduction: money('0.00'),
    retentionInitializedAt: null,
    squadCompletedAt: null as Date | null,
    squadCompletionSource: null as string | null,
  }));

  const snapshot = {
    dataset: { id: id(900) },
    teams: [
      { teamCode: 'TEAM10' },
      { teamCode: 'TEAM11' },
    ],
    rulebook: {
      minimumLocalPlayers: 0,
      minimumUnder22Players: 0,
    },
    players: players.map(row => ({
      playerId: row.playerId,
      basePrice: '100.00' as string | null,
      isOverseas: false as boolean | null,
    })),
  };

  const bids: {
    id: string;
    auctionId: string;
    auctionPlayerId: string;
    teamId: string;
    amount: ReturnType<typeof money>;
    status: string;
    createdAt: Date;
  }[] = [];

  const addBid = (
    playerIndex: number,
    teamId = id(10),
    amount = '100.00',
  ) => {
    const player = players[playerIndex];

    const bid = {
      id: id(500 + bids.length),
      auctionId,
      auctionPlayerId: player.id,
      teamId,
      amount: money(amount),
      status: 'VALID',
      createdAt: new Date(
        player.biddingStartedAt.getTime() + 1000,
      ),
    };

    bids.push(bid);

    return bid;
  };

  const db = {
    reauctionRound: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async (): Promise<{
        id: string;
        auctionId: string;
        status: string;
        createdAt: Date;
        finalizedAt: Date | null;
        completedAt: Date | null;
      }[]> => []),
    },
    reauctionRequest: {
      findMany: vi.fn(async (): Promise<{
        id: string;
        auctionId: string;
        roundId: string;
        auctionPlayerId: string;
        teamId: string;
        createdAt: Date;
        updatedAt: Date;
        withdrawnAt: Date | null;
      }[]> => []),
    },
    reauctionAttempt: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async (): Promise<{
        auctionPlayerId: string;
        roundId: string;
        completedAt: Date | null;
      }[]> => []),
    },
    bid: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => bids),
    },
    auction: {
      findUnique: vi.fn(async () => auction),
    },
    auctionPlayer: {
      findMany: vi.fn(async () => players),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn(async () => allocations),
    },
    auctionRetainedPlayer: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
    },
    auctionTeam: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => teams),
    },
  };

  const initialization = {
    datasetId: snapshot.dataset.id,
    queueMode: 'ALL_PLAYERS',
    playerCount: players.length,
    players: players.map(row => ({
      playerId: row.playerId,
      basePrice: '100.00',
      officialSerial: row.officialSerial,
      setNumber: row.setNumber,
      setCode: row.setCode,
      setAssignmentSource: row.setAssignmentSource,
    })),
  };

  mocks.initialization.mockReturnValue(initialization);
  mocks.snapshots.mockResolvedValue(snapshot);
  mocks.normalize.mockReturnValue(rules);

  const tx = db as unknown as Prisma.TransactionClient;

  return {
    auction,
    players,
    allocations,
    teams,
    snapshot,
    initialization,
    bids,
    addBid,
    db,
    tx,
    read: () =>
      readLockedFreshSquadReauctionEligibility(tx, auctionId),
  };
}

describe('Trusted Fresh Squad reauction eligibility reader', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('derives eligibility from verified persisted records', async () => {
    const f = fixture();

    const result = await f.read();

    expect(result).toMatchObject({
      auctionId,
      totalTeamCount: 2,
      completedTeamCount: 0,
      unsoldPlayerCount: 3,
      eligibleUnsoldPlayerCount: 3,
    });

    expect(result.eligible).toEqual(
      f.players.map(row => ({
        auctionPlayerId: row.id,
        eligibleTeamIds: [id(10), id(11)],
      })),
    );

    expect(mocks.snapshots).toHaveBeenCalledWith(
      f.tx, auctionId,
    );
  });

  it('reconstructs the official finalized inventory', async () => {
    const f = fixture();
    await f.read();

    expect(mocks.initialization).toHaveBeenCalledWith({
      datasetId: f.snapshot.dataset.id,
      datasetPlayers: f.snapshot.players,
      excludedPlayerIds: [],
      queueMode: 'ALL_PLAYERS',
    });
  });

  it('rejects an omitted finalized player and allocation', async () => {
    const f = fixture();
    f.players.pop();
    f.allocations.pop();
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate reconstructed player identities', async () => {
    const f = fixture();
    f.initialization.players[1].playerId =
      f.initialization.players[0].playerId;
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an inconsistent reconstructed player count', async () => {
    const f = fixture();
    f.initialization.playerCount += 1;
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an incorrect reconstructed dataset', async () => {
    const f = fixture();
    f.initialization.datasetId = id(999);
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects altered official serial metadata', async () => {
    const f = fixture();
    f.players[0].officialSerial += 1;
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects altered set number', async () => {
    const f = fixture();
    f.players[0].setNumber = 1;
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects altered set code', async () => {
    const f = fixture();
    f.players[0].setCode = 'INVALID';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects altered set assignment source', async () => {
    const f = fixture();
    f.players[0].setAssignmentSource = 'INVALID';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a reconstructed base price mismatch', async () => {
    const f = fixture();
    f.initialization.players[0].basePrice = '200.00';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate locked exclusions', async () => {
    const f = fixture();
    f.auction.excludedPlayerIds = [id(21), id(21)];
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an unsupported finalized queue mode', async () => {
    const f = fixture();
    f.auction.queueMode = 'INVALID';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an unselected participating team', async () => {
    const f = fixture();
    f.teams[0].teamCode = 'OTHER';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an unofficial locked team selection', async () => {
    const f = fixture();
    f.auction.selectedTeams[0] = 'OTHER';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate selected team codes', async () => {
    const f = fixture();
    f.auction.selectedTeams[1] = 'TEAM10';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate official team evidence', async () => {
    const f = fixture();
    f.snapshot.teams[1].teamCode = 'TEAM10';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects invalid participating team ownership', async () => {
    const f = fixture();
    f.teams[0].ownerUserId = 'invalid';
    await expect(f.read()).rejects.toThrow();
  });

  it('rejects AUTO_MAXIMUM below maximum squad size', async () => {
    const f = fixture();

    for (const row of f.players.slice(0, 2)) {
      row.status = 'SOLD';
      row.teamId = id(10);
      row.soldPrice = money('100.00');
    }

    f.teams[0].remainingPurse = money('800.00');
    f.addBid(0);
    f.addBid(1);
    f.teams[0].squadCompletedAt = date(200000);
    f.teams[0].squadCompletionSource = 'AUTO_MAXIMUM';

    await expect(f.read()).rejects.toThrow(
      'invalid automatic maximum completion',
    );
  });

  it('rejects missing completion at maximum squad size', async () => {
    const f = fixture();

    mocks.normalize.mockReturnValue({
      ...rules,
      maximumSquadSize: 2,
    });

    for (const row of f.players.slice(0, 2)) {
      row.status = 'SOLD';
      row.teamId = id(10);
      row.soldPrice = money('100.00');
    }

    f.teams[0].remainingPurse = money('800.00');
    f.addBid(0);
    f.addBid(1);

    await expect(f.read()).rejects.toThrow(
      'missing automatic maximum completion',
    );
  });

  it('returns an immutable result', async () => {
    const result = await fixture().read();

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.eligible)).toBe(true);
    expect(Object.isFrozen(result.eligible[0])).toBe(true);
  });

  it('rejects invalid auction identifiers before reading', async () => {
    const f = fixture();

    await expect(
      readLockedFreshSquadReauctionEligibility(
        f.tx, 'invalid',
      ),
    ).rejects.toThrow();

    expect(mocks.snapshots).not.toHaveBeenCalled();
    expect(f.db.auction.findUnique).not.toHaveBeenCalled();
  });

  it('propagates snapshot verification failure', async () => {
    const f = fixture();

    mocks.snapshots.mockRejectedValue(
      new Error('Snapshot verification failed'),
    );

    await expect(f.read()).rejects.toThrow(
      'Snapshot verification failed',
    );

    expect(f.db.auctionPlayer.findMany).not.toHaveBeenCalled();
  });

  it.each(['PAUSED', 'COMPLETED', 'DRAFT'])(
    'rejects auction status %s',
    async status => {
      const f = fixture();
      f.auction.status = status;

      await expect(f.read()).rejects.toThrow();
    },
  );

  it.each([
    'SET_PREPARATION',
    'FINAL_REVIEW',
    'FINISHED',
    'UNSOLD_NOMINATION',
  ])('rejects unsupported phase %s', async phase => {
    const f = fixture();
    f.auction.phase = phase;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a different auction format', async () => {
    const f = fixture();
    f.auction.format = 'OFFICIAL_RETENTION';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a different auction mode', async () => {
    const f = fixture();
    f.auction.mode = 'FULLY_CUSTOMISED';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects inconsistent configuration timestamps', async () => {
    const f = fixture();

    f.auction.configurationLockedAt = date(3000);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects future queue finalization', async () => {
    const f = fixture();

    f.auction.queueFinalizedAt =
      new Date(Date.now() + 60000);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unsupported local-player requirements', async () => {
    const f = fixture();

    f.snapshot.rulebook.minimumLocalPlayers = 1;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unsupported under-22 requirements', async () => {
    const f = fixture();

    f.snapshot.rulebook.minimumUnder22Players = 1;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate official inventory', async () => {
    const f = fixture();

    f.snapshot.players.push(f.snapshot.players[0]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects missing player allocations', async () => {
    const f = fixture();

    f.allocations.pop();

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate allocations', async () => {
    const f = fixture();

    f.allocations[1].playerId =
      f.allocations[0].playerId;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects cross-auction allocations', async () => {
    const f = fixture();

    f.allocations[0].auctionId = id(999);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects non-pool allocations', async () => {
    const f = fixture();

    f.allocations[0].allocationType = 'RETAINED';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects retained records in Fresh Squad', async () => {
    const f = fixture();

    f.db.auctionRetainedPlayer.findMany
      .mockResolvedValue([{ id: id(500) }]);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects fewer than two teams', async () => {
    const f = fixture();

    f.teams.pop();

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects duplicate team codes', async () => {
    const f = fixture();

    f.teams[1].teamCode = f.teams[0].teamCode;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects cross-auction teams', async () => {
    const f = fixture();

    f.teams[0].auctionId = id(999);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects teams without an owner', async () => {
    const f = fixture();

    f.teams[0].ownerUserId = '';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an incorrect initial purse', async () => {
    const f = fixture();

    f.teams[0].totalPurse = money('999.99');

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects nonzero retention deductions', async () => {
    const f = fixture();

    f.teams[0].retentionDeduction = money('1.00');

    await expect(f.read()).rejects.toThrow();
  });

  it.each(['LIVE', 'QUEUED', 'NOT_AUCTIONED'])(
    'rejects unresolved or unsupported player status %s',
    async status => {
      const f = fixture();

      f.players[0].status = status;

      await expect(f.read()).rejects.toThrow();
    },
  );

  it('rejects duplicate queue positions', async () => {
    const f = fixture();

    f.players[1].queueOrder = f.players[0].queueOrder;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects cross-auction player records', async () => {
    const f = fixture();

    f.players[0].auctionId = id(999);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects official base price mismatches', async () => {
    const f = fixture();

    f.snapshot.players[0].basePrice = '100.01';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects missing official base prices', async () => {
    const f = fixture();

    f.snapshot.players[0].basePrice = null;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unknown overseas classification', async () => {
    const f = fixture();

    f.snapshot.players[0].isOverseas = null;

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unsold players assigned to a team', async () => {
    const f = fixture();

    f.players[0].teamId = id(10);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unsold players with a sold price', async () => {
    const f = fixture();

    f.players[0].soldPrice = money('100.00');

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects completion before bidding ends', async () => {
    const f = fixture();

    f.players[0].completedAt =
      new Date(f.players[0].biddingEndsAt.getTime() - 1);

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects unexplained purse deductions', async () => {
    const f = fixture();

    f.teams[0].remainingPurse = money('999.99');

    await expect(f.read()).rejects.toThrow();
  });

  it('reconciles a sold player and excludes it from reauction', async () => {
    const f = fixture();

    f.players[0].status = 'SOLD';
    f.players[0].teamId = id(10);
    f.players[0].soldPrice = money('150.00');

    f.teams[0].remainingPurse = money('850.00');
    f.addBid(0, id(10), '150.00');

    const result = await f.read();

    expect(result.unsoldPlayerCount).toBe(2);
    expect(result.eligibleUnsoldPlayerCount).toBe(2);

    expect(result.eligible.map(row => row.auctionPlayerId))
      .toEqual([id(2), id(3)]);
  });

  it('rejects a sold player assigned outside the auction', async () => {
    const f = fixture();

    f.players[0].status = 'SOLD';
    f.players[0].teamId = id(999);
    f.players[0].soldPrice = money('100.00');

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects a sold price below base price', async () => {
    const f = fixture();

    f.players[0].status = 'SOLD';
    f.players[0].teamId = id(10);
    f.players[0].soldPrice = money('99.99');

    await expect(f.read()).rejects.toThrow();
  });

  it('excludes a legitimately completed team', async () => {
    const f = fixture();

    for (const row of f.players.slice(0, 2)) {
      row.status = 'SOLD';
      row.teamId = id(10);
      row.soldPrice = money('100.00');
    }

    f.teams[0].remainingPurse = money('800.00');
    f.addBid(0);
    f.addBid(1);
    f.teams[0].squadCompletedAt = date(200000);
    f.teams[0].squadCompletionSource = 'DECLARE';

    const result = await f.read();

    expect(result.completedTeamCount).toBe(1);
    expect(result.eligible).toEqual([{
      auctionPlayerId: id(3),
      eligibleTeamIds: [id(11)],
    }]);
  });

  it('rejects inconsistent completion metadata', async () => {
    const f = fixture();

    f.teams[0].squadCompletionSource = 'DECLARE';

    await expect(f.read()).rejects.toThrow();
  });

  it('rejects an UNSOLD player with a valid bid', async () => {
    const f = fixture();
    f.addBid(0);

    await expect(f.read()).rejects.toThrow(
      'unsold player has a valid historical bid',
    );
  });

  it('ignores INVALID bids for winner selection', async () => {
    const f = fixture();
    f.addBid(0).status = 'INVALID';

    expect((await f.read()).unsoldPlayerCount).toBe(3);
  });

  it('rejects a cross-auction bid', async () => {
    const f = fixture();
    f.addBid(0).auctionId = id(999);

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects an unknown bid player', async () => {
    const f = fixture();
    f.addBid(0).auctionPlayerId = id(999);

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects an unknown bidding team', async () => {
    const f = fixture();
    f.addBid(0).teamId = id(999);

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects duplicate historical bid identifiers', async () => {
    const f = fixture();
    const bid = f.addBid(0);
    bid.status = 'INVALID';
    f.bids.push({ ...bid });

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects a bid before player activation', async () => {
    const f = fixture();

    f.addBid(0).createdAt = new Date(
      f.players[0].biddingStartedAt.getTime() - 1,
    );

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects a bid after the bidding deadline', async () => {
    const f = fixture();

    f.addBid(0).createdAt = new Date(
      f.players[0].biddingEndsAt.getTime() + 1,
    );

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid reference or timestamp',
    );
  });

  it('rejects unsupported historical bid status', async () => {
    const f = fixture();
    f.addBid(0).status = 'UNKNOWN';

    await expect(f.read()).rejects.toThrow(
      'unsupported historical bid status',
    );
  });

  it('rejects a valid bid below base price', async () => {
    const f = fixture();
    f.addBid(0, id(10), '99.99');

    await expect(f.read()).rejects.toThrow(
      'invalid historical bid amount',
    );
  });

  function soldFixture() {
    const f = fixture();

    f.players[0].status = 'SOLD';
    f.players[0].teamId = id(10);
    f.players[0].soldPrice = money('150.00');
    f.teams[0].remainingPurse = money('850.00');

    return f;
  }

  it('rejects a SOLD result without a valid bid', async () => {
    const f = soldFixture();

    await expect(f.read()).rejects.toThrow(
      'sold result does not match historical winner',
    );
  });

  it('rejects a mismatched winning price', async () => {
    const f = soldFixture();
    f.addBid(0, id(10), '149.00');

    await expect(f.read()).rejects.toThrow(
      'sold result does not match historical winner',
    );
  });

  it('rejects a mismatched winning team', async () => {
    const f = soldFixture();
    f.addBid(0, id(11), '150.00');

    await expect(f.read()).rejects.toThrow(
      'sold result does not match historical winner',
    );
  });

  it('rejects a higher bid from another team', async () => {
    const f = soldFixture();
    f.addBid(0, id(10), '150.00');
    f.addBid(0, id(11), '160.00');

    await expect(f.read()).rejects.toThrow(
      'sold result does not match historical winner',
    );
  });

  it('accepts the correct highest valid bid', async () => {
    const f = soldFixture();
    f.addBid(0, id(11), '140.00');
    f.addBid(0, id(10), '150.00');

    expect((await f.read()).unsoldPlayerCount).toBe(2);
  });

  it('rejects a bid after team completion', async () => {
    const f = soldFixture();

    const bid = f.addBid(0, id(10), '150.00');

    f.teams[0].squadCompletedAt = new Date(
      bid.createdAt.getTime() - 1,
    );

    f.teams[0].squadCompletionSource = 'DECLARE';

    await expect(f.read()).rejects.toThrow(
      'historical bid after squad completion',
    );
  });

  it('rejects settlement after team completion', async () => {
    const f = soldFixture();

    const bid = f.addBid(0, id(10), '150.00');

    f.teams[0].squadCompletedAt = new Date(
      bid.createdAt.getTime() + 1,
    );

    f.teams[0].squadCompletionSource = 'DECLARE';

    await expect(f.read()).rejects.toThrow(
      'purchase completed after squad completion',
    );
  });

  it('rejects gaps in finalized queue positions', async () => {
    const f = fixture();
    f.players[2].queueOrder = 5;

    await expect(f.read()).rejects.toThrow(
      'non-contiguous finalized queue positions',
    );
  });

  it('rejects a contiguous zero-based queue', async () => {
    const f = fixture();

    f.players.forEach((player, index) => {
      player.queueOrder = index;
    });

    await expect(f.read()).rejects.toThrow(
      'non-contiguous finalized queue positions',
    );
  });

  it('rejects negative queue positions', async () => {
    const f = fixture();
    f.players[0].queueOrder = -1;

    await expect(f.read()).rejects.toThrow(
      'non-contiguous finalized queue positions',
    );
  });
});


describe('Completed reauction eligibility integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function historicalFixture() {
    const f = fixture();

    f.db.reauctionRound.count.mockResolvedValue(1);

    f.teams[0].remainingPurse = money('900.00');

    const history = {
      auctionId,
      completedRoundCount: 1,
      remainingUnsoldPlayerIds: [id(2), id(3)],
      accounting: [
        {
          teamId: id(10),
          squadSize: 1,
          overseasPlayers: 0,
          spentMinor: 10000n,
          remainingMinor: 90000n,
          purchasedPlayerIds: [id(1)],
        },
        {
          teamId: id(11),
          squadSize: 0,
          overseasPlayers: 0,
          spentMinor: 0n,
          remainingMinor: 100000n,
          purchasedPlayerIds: [],
        },
      ],
    };

    mocks.history.mockResolvedValue(history);

    return { ...f, history };
  }

  function finalizedFixture() {
    const f = historicalFixture();

    const roundId = id(950);

    const queue = Object.freeze([
      Object.freeze({
        id: id(951),
        auctionPlayerId: id(2),
        queueOrder: 1,
        status: 'QUEUED' as const,
        basePrice: '100.00',
      }),
    ]);

    const history = {
      ...f.history,
      currentFinalizedId: roundId,
      finalizedQueue: queue,
    };

    mocks.history.mockResolvedValue(history);

    return { ...f, roundId, queue, finalizedHistory: history };
  }

  it('returns the verified finalized queue after completed history', async () => {
    const f = finalizedFixture();

    const result = await readLockedFreshSquadReauctionEligibility(
      f.tx, f.finalizedHistory.auctionId, f.roundId,
    );

    expect(result.finalizedQueue).toEqual(f.queue);

    expect(result.eligible.map(p => p.auctionPlayerId))
      .toEqual([id(2), id(3)]);

    expect(Object.isFrozen(result.finalizedQueue)).toBe(true);

    expect(mocks.history).toHaveBeenCalledWith(
      f.tx,
      expect.objectContaining({
        allowCurrentDraft: false,
        expectedFinalizedRoundId: f.roundId,
      }),
    );
  });

  it('rejects a mismatched finalized round identity', async () => {
    const f = finalizedFixture();

    await expect(readLockedFreshSquadReauctionEligibility(
      f.tx, f.finalizedHistory.auctionId, id(999),
    )).rejects.toThrow('finalized round identity mismatch');
  });

  it('rejects missing finalized round identity', async () => {
    const f = finalizedFixture();

    mocks.history.mockResolvedValue({
      ...f.finalizedHistory,
      currentFinalizedId: null,
    });

    await expect(readLockedFreshSquadReauctionEligibility(
      f.tx, f.finalizedHistory.auctionId, f.roundId,
    )).rejects.toThrow('finalized round identity mismatch');
  });

  it('propagates finalized history integrity failures', async () => {
    const f = finalizedFixture();

    mocks.history.mockRejectedValue(
      new Error('Finalized queue integrity failure'),
    );

    await expect(readLockedFreshSquadReauctionEligibility(
      f.tx, f.finalizedHistory.auctionId, f.roundId,
    )).rejects.toThrow('Finalized queue integrity failure');
  });

  it('does not expose finalized queue in ordinary eligibility mode', async () => {
    const f = finalizedFixture();

    const result = await f.read();

    expect(result.finalizedQueue).toEqual([]);

    expect(mocks.history).toHaveBeenCalledWith(
      f.tx,
      expect.objectContaining({
        allowCurrentDraft: true,
        expectedFinalizedRoundId: undefined,
      }),
    );
  });

  it('verifies finalized history even before the first completed round', async () => {
    const f = fixture();

    const roundId = id(950);

    f.db.reauctionRound.count.mockResolvedValue(0);

    const queue = Object.freeze([
      Object.freeze({
        id: id(951),
        auctionPlayerId: id(1),
        queueOrder: 1,
        status: 'QUEUED' as const,
        basePrice: '100.00',
      }),
    ]);

    mocks.history.mockResolvedValue({
      auctionId: id(100),
      roundCount: 1,
      completedRoundCount: 0,
      currentDraftId: null,
      currentFinalizedId: roundId,
      finalizedQueue: queue,
      attemptCount: 0,
      verifiedBids: [],
      remainingUnsoldPlayerIds: [id(1), id(2), id(3)],
      accounting: [id(10), id(11)].map(teamId => ({
        teamId,
        squadSize: 0,
        overseasPlayers: 0,
        spentMinor: 0n,
        remainingMinor: 100000n,
        purchasedPlayerIds: [],
      })),
    });

    const result = await readLockedFreshSquadReauctionEligibility(
      f.tx, id(100), roundId,
    );

    expect(result.finalizedQueue).toEqual(queue);
    expect(result.unsoldPlayerCount).toBe(3);

    expect(mocks.history).toHaveBeenCalledWith(
      f.tx,
      expect.objectContaining({
        expectedFinalizedRoundId: roundId,
        allowCurrentDraft: false,
      }),
    );
  });

  it('excludes players purchased in a completed reauction', async () => {
    const f = historicalFixture();
    const result = await f.read();

    expect(result.unsoldPlayerCount).toBe(2);
    expect(result.eligible.map(p => p.auctionPlayerId))
      .toEqual([id(2), id(3)]);
  });

  it('preserves the original unsold result', async () => {
    const f = historicalFixture();

    await f.read();

    expect(f.players[0].status).toBe('UNSOLD');
    expect(f.players[0].teamId).toBeNull();
    expect(f.players[0].soldPrice).toBeNull();
  });

  it('passes original records to authoritative history reader', async () => {
    const f = historicalFixture();

    await f.read();

    expect(mocks.history).toHaveBeenCalledWith(
      f.tx,
      expect.objectContaining({
        auctionId,
        originalResults: expect.arrayContaining([
          expect.objectContaining({
            auctionPlayerId: id(1),
            status: 'UNSOLD',
            basePrice: '100.00',
          }),
        ]),
      }),
    );
  });

  it('rejects historical purse inconsistencies', async () => {
    const f = historicalFixture();

    f.teams[0].remainingPurse = money('800.00');

    await expect(f.read()).rejects.toThrow(
      'team purse reconciliation failed',
    );
  });

  it('rejects a mismatched historical auction', async () => {
    const f = historicalFixture();

    f.history.auctionId = id(999);

    await expect(f.read()).rejects.toThrow(
      'historical accounting identity mismatch',
    );
  });

  it('rejects a mismatched completed round count', async () => {
    const f = historicalFixture();

    f.history.completedRoundCount = 2;

    await expect(f.read()).rejects.toThrow(
      'historical accounting identity mismatch',
    );
  });

  it('rejects unknown accounting teams', async () => {
    const f = historicalFixture();

    f.history.accounting[0].teamId = id(999);

    await expect(f.read()).rejects.toThrow(
      'invalid historical accounting team',
    );
  });

  it('rejects duplicate accounting teams', async () => {
    const f = historicalFixture();

    f.history.accounting[1].teamId = id(10);

    await expect(f.read()).rejects.toThrow(
      'invalid historical accounting team',
    );
  });

  it('rejects purchased players in remaining inventory', async () => {
    const f = historicalFixture();

    f.history.remainingUnsoldPlayerIds.push(id(1));

    await expect(f.read()).rejects.toThrow(
      'purchased player remains eligible',
    );
  });

  it('rejects unknown remaining inventory', async () => {
    const f = historicalFixture();

    f.history.remainingUnsoldPlayerIds.push(id(999));

    await expect(f.read()).rejects.toThrow(
      'invalid historical unsold inventory',
    );
  });

  it('rejects duplicate remaining inventory', async () => {
    const f = historicalFixture();

    f.history.remainingUnsoldPlayerIds.push(id(2));

    await expect(f.read()).rejects.toThrow(
      'invalid historical unsold inventory',
    );
  });

  it('propagates authoritative history rejection', async () => {
    const f = historicalFixture();

    mocks.history.mockRejectedValue(
      new Error('Invalid persisted history'),
    );

    await expect(f.read()).rejects.toThrow(
      'Invalid persisted history',
    );
  });

  it('preserves initial eligibility without completed rounds', async () => {
    const f = fixture();

    const result = await f.read();

    expect(result.unsoldPlayerCount).toBe(3);
    expect(mocks.history).not.toHaveBeenCalled();
  });
});


describe('Direct paused Fresh Squad eligibility routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function pausedFixture() {
    const f = fixture();
    const pausedAt = date(250000);
    const roundId = id(700);

    Object.assign(f.auction, {
      status: 'PAUSED',
      phase: 'BIDDING',
      emergencyPausedAt: pausedAt,
      emergencyPauseRemainingMs: 18000,
      emergencyPausePhase: 'BIDDING',
      emergencyPausePlayerId: f.players[0].id,
    });

    mocks.pausedSnapshots.mockResolvedValue(f.snapshot);

    const read = () =>
      readLockedPausedFreshSquadReauctionEligibility(
        f.tx,
        auctionId,
        roundId,
        pausedAt,
      );

    return { ...f, pausedAt, roundId, read };
  }


  function verifiedPausedFixture() {
    const f = pausedFixture();

    const activeState = Object.freeze({
      auctionId,
      roundId: f.roundId,
      liveAttemptId: id(701),
      auctionPlayerId: f.players[0].id,
      expired: false,
      leadingTeamId: null,
      highestBid: null,
      queue: Object.freeze({
        auctionId,
        roundId: f.roundId,
        liveAttemptId: id(701),
        auctionPlayerId: f.players[0].id,
        basePrice: '100.00',
        queueOrder: 1,
        biddingStartedAtMs: f.pausedAt.getTime() - 12000,
        biddingEndsAtMs: f.pausedAt.getTime() + 18000,
        expired: false,
        settledCount: 0,
        queuedCount: 0,
        attemptCount: 1,
      }),
      bids: Object.freeze({
        auctionId,
        attemptId: id(701),
        auctionPlayerId: f.players[0].id,
        leadingBidId: null,
        leadingTeamId: null,
        highestBid: null,
        highestBidMinor: null,
        validBidCount: 0,
        totalBidCount: 0,
        expired: false,
      }),
    });

    const history = {
      auctionId,
      roundCount: 1,
      completedRoundCount: 0,
      currentDraftId: null,
      currentFinalizedId: null,
      currentActiveId: f.roundId,
      finalizedQueue: [],
      attemptCount: 1,
      verifiedBids: [],
      activeState,
      remainingUnsoldPlayerIds: f.players.map(p => p.id),
      accounting: f.teams.map(team => ({
        teamId: team.id,
        squadSize: 0,
        overseasPlayers: 0,
        spentMinor: 0n,
        remainingMinor: 100000n,
        purchasedPlayerIds: [],
      })),
    };

    f.db.reauctionRound.count.mockResolvedValue(0);

    mocks.pausedHistory.mockResolvedValue(history);

    return { ...f, activeState, history };
  }

  it('successfully reconstructs verified paused eligibility', async () => {
    const f = verifiedPausedFixture();

    const result = await f.read();

    expect(result.auctionId).toBe(auctionId);
    expect(result.activeState).toEqual(f.activeState);
    expect(result.totalTeamCount).toBe(f.teams.length);
    expect(result.completedTeamCount).toBe(0);
    expect(result.unsoldPlayerCount).toBe(f.players.length);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses only the paused snapshot and frozen history readers', async () => {
    const f = verifiedPausedFixture();

    await f.read();

    expect(mocks.pausedSnapshots).toHaveBeenCalledWith(
      f.tx, auctionId,
    );

    expect(mocks.pausedHistory).toHaveBeenCalledTimes(1);

    expect(mocks.pausedHistory).toHaveBeenCalledWith(
      f.tx,
      expect.objectContaining({
        auctionId,
        expectedActiveRoundId: f.roundId,
        expectedFinalizedRoundId: undefined,
        allowCurrentDraft: false,
      }),
      f.pausedAt,
    );

    expect(mocks.snapshots).not.toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('preserves the original unsold player during paused recovery', async () => {
    const f = verifiedPausedFixture();

    await f.read();

    expect(f.players[0].status).toBe('UNSOLD');
    expect(f.players[0].teamId).toBeNull();
    expect(f.players[0].soldPrice).toBeNull();
  });

  it('rejects a mismatched active round in paused history', async () => {
    const f = verifiedPausedFixture();

    mocks.pausedHistory.mockResolvedValue({
      ...f.history,
      currentActiveId: id(999),
    });

    await expect(f.read()).rejects.toThrow(
      'active round identity mismatch',
    );
  });

  it('rejects missing verified active state during paused recovery', async () => {
    const f = verifiedPausedFixture();

    mocks.pausedHistory.mockResolvedValue({
      ...f.history,
      activeState: null,
    });

    await expect(f.read()).rejects.toThrow(
      'active round identity mismatch',
    );
  });

  it('rejects historical accounting belonging to another auction', async () => {
    const f = verifiedPausedFixture();

    mocks.pausedHistory.mockResolvedValue({
      ...f.history,
      auctionId: id(999),
    });

    await expect(f.read()).rejects.toThrow(
      'historical accounting identity mismatch',
    );
  });

  it('rejects a purse mismatch during paused reconstruction', async () => {
    const f = verifiedPausedFixture();

    f.teams[0].remainingPurse = money('800.00');

    await expect(f.read()).rejects.toThrow(
      'team purse reconciliation failed',
    );
  });

  it('propagates frozen history failures without active fallback', async () => {
    const f = verifiedPausedFixture();

    mocks.pausedHistory.mockRejectedValue(
      new Error('Frozen history integrity failure'),
    );

    await expect(f.read()).rejects.toThrow(
      'Frozen history integrity failure',
    );

    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects an invalid paused round identity', async () => {
    const f = pausedFixture();

    await expect(
      readLockedPausedFreshSquadReauctionEligibility(
        f.tx, auctionId, 'invalid', f.pausedAt,
      ),
    ).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('rejects an invalid frozen timestamp', async () => {
    const f = pausedFixture();

    await expect(
      readLockedPausedFreshSquadReauctionEligibility(
        f.tx, auctionId, f.roundId, new Date(NaN),
      ),
    ).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('rejects a future frozen timestamp', async () => {
    const f = pausedFixture();

    await expect(
      readLockedPausedFreshSquadReauctionEligibility(
        f.tx,
        auctionId,
        f.roundId,
        new Date(Date.now() + 60000),
      ),
    ).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('does not fall back to the active snapshot loader', async () => {
    const f = pausedFixture();

    mocks.pausedSnapshots.mockRejectedValue(
      new Error('Paused snapshot verification failed'),
    );

    await expect(f.read()).rejects.toThrow(
      'Paused snapshot verification failed',
    );

    expect(mocks.pausedSnapshots).toHaveBeenCalledWith(
      f.tx, auctionId,
    );

    expect(mocks.snapshots).not.toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects a persisted pause timestamp mismatch', async () => {
    const f = pausedFixture();

    Object.assign(f.auction, {
      emergencyPausedAt: new Date(
        f.pausedAt.getTime() - 1000,
      ),
    });

    await expect(f.read()).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('rejects an active parent in paused recovery', async () => {
    const f = pausedFixture();

    f.auction.status = 'ACTIVE';

    await expect(f.read()).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('rejects paused recovery outside bidding', async () => {
    const f = pausedFixture();

    f.auction.phase = 'SET_PREPARATION';

    await expect(f.read()).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
  });

  it('prevents the ordinary active reader from accepting a paused parent', async () => {
    const f = pausedFixture();

    await expect(
      readLockedFreshSquadReauctionEligibility(
        f.tx, auctionId, undefined, f.roundId,
      ),
    ).rejects.toThrow();

    expect(mocks.pausedHistory).not.toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
  });
});


describe('Final-review historical accounting integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function reviewFixture() {
    const f = fixture();
    const startedAt = date(400000);

    f.db.reauctionRound.findMany.mockResolvedValue([{
      id: id(950),
      auctionId,
      status: 'COMPLETED',
      createdAt: date(200000),
      finalizedAt: date(210000),
      completedAt: date(300000),
    }]);

    f.db.reauctionRequest.findMany.mockResolvedValue([]);


    Object.assign(f.auction, {
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt: startedAt,
      finalReviewEndsAt: new Date(
        startedAt.getTime() + 60000,
      ),
      currentSetNumber: null,
    });

    mocks.finalReviewSnapshots.mockResolvedValue(f.snapshot);

    f.db.reauctionRound.count.mockImplementation(
      async (...args: unknown[]) => {
        const query = args[0] as {
          where?: { status?: unknown; OR?: unknown };
        } | undefined;

        return query?.where?.status === 'COMPLETED'
          && !query.where.OR ? 1 : 0;
      },
    );

    f.db.reauctionAttempt.count.mockResolvedValue(0);
    f.db.bid.count.mockResolvedValue(0);

    const history = {
      auctionId,
      roundCount: 1,
      completedRoundCount: 1,
      currentDraftId: null,
      currentFinalizedId: null,
      currentActiveId: null,
      finalizedQueue: [],
      activeState: null,
      attemptCount: 3,
      verifiedBids: [],
      remainingUnsoldPlayerIds: [],
      accounting: [
        {
          teamId: id(10),
          squadSize: 2,
          overseasPlayers: 0,
          spentMinor: 20000n,
          remainingMinor: 80000n,
          purchasedPlayerIds: [id(1), id(2)],
        },
        {
          teamId: id(11),
          squadSize: 1,
          overseasPlayers: 0,
          spentMinor: 10000n,
          remainingMinor: 90000n,
          purchasedPlayerIds: [id(3)],
        },
      ],
    };

    mocks.normalize.mockReturnValue({
      ...rules,
      minimumSquadSize: 1,
    });

    f.teams[0].remainingPurse = money('800.00');
    f.teams[1].remainingPurse = money('900.00');

    for (const team of f.teams) {
      team.squadCompletedAt = date(350000);
      team.squadCompletionSource = 'DECLARE';
    }

    f.db.auctionTeam.findMany.mockResolvedValue(f.teams);
    f.db.auctionTeam.count.mockResolvedValue(0);

    mocks.history.mockResolvedValue(history);

    const read = () => readLockedFinalReviewReauctionEligibility(f.tx, auctionId);

    return { ...f, history, startedAt, read };
  }

  it('reconstructs completed squads and historical purchases', async () => {
    const f = reviewFixture();
    const result = await f.read();

    expect(result.auctionId).toBe(auctionId);
    expect(result.completedTeamCount).toBe(2);
    expect(result.totalTeamCount).toBe(2);
    expect(result.activeState).toBeNull();
    expect(result.finalizedQueue).toEqual([]);
    expect(result.trustedTeams.every(team => team.completed)).toBe(true);
    expect(result.unsoldPlayerCount).toBe(0);
  });

  it('preserves all original unsold records', async () => {
    const f = reviewFixture();
    await f.read();

    for (const player of f.players) {
      expect(player.status).toBe('UNSOLD');
      expect(player.teamId).toBeNull();
      expect(player.soldPrice).toBeNull();
    }
  });


  function requestReviewFixture() {
    const f = reviewFixture();

    const request = {
      id: id(951),
      auctionId,
      roundId: id(950),
      auctionPlayerId: id(3),
      teamId: id(10),
      createdAt: date(201000),
      updatedAt: date(202000),
      withdrawnAt: null as Date | null,
    };

    f.db.reauctionRequest.findMany.mockResolvedValue([request]);

    return { ...f, request };
  }

  it('verifies valid private request history during final review', async () => {
    const f = requestReviewFixture();

    // Use a verified original UNSOLD player.
    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    await expect(f.read()).resolves.toBeDefined();

    expect(f.db.reauctionRequest.findMany).toHaveBeenCalledTimes(1);

    expect(f.db.reauctionRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: expect.arrayContaining([
            { auctionId },
            { roundId: { in: [id(950)] } },
            {
              auctionPlayerId: {
                in: f.players.map(row => row.id),
              },
            },
            {
              teamId: {
                in: f.teams.map(team => team.id),
              },
            },
          ]),
        },
      }),
    );
  });


  it('rejects requests created after squad completion', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    f.teams[0].squadCompletedAt = new Date(
      f.request.createdAt.getTime() - 1,
    );

    await expect(f.read()).rejects.toThrow(
      'request created after squad completion',
    );
  });

  it('rejects active requests restored after squad completion', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    f.teams[0].squadCompletedAt = new Date(
      f.request.createdAt.getTime(),
    );

    f.request.updatedAt = new Date(
      f.request.createdAt.getTime() + 1,
    );

    await expect(f.read()).rejects.toThrow(
      'request restored after squad completion',
    );
  });

  it('rejects requests predating original player settlement', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    const rounds = await f.db.reauctionRound.findMany();

    f.request.createdAt = new Date(
      rounds[0].createdAt.getTime() + 1,
    );

    f.request.updatedAt = f.request.createdAt;

    player.completedAt = new Date(
      f.request.createdAt.getTime() + 1,
    );

    await expect(f.read()).rejects.toThrow(
      'request predates original settlement',
    );
  });

  it('preserves valid requests made before squad completion', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    await expect(f.read()).resolves.toBeDefined();

    expect(f.db.reauctionAttempt.findMany).toHaveBeenCalledWith({
      where: {
        auctionId,
        auctionPlayerId: { in: [player.id] },
        status: 'SOLD',
      },
      select: {
        auctionPlayerId: true,
        roundId: true,
        completedAt: true,
      },
    });
  });

  it('rejects duplicate historical purchases for a requested player', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    const purchase = {
      auctionPlayerId: player.id,
      roundId: f.request.roundId,
      completedAt: new Date(f.request.updatedAt.getTime() + 1),
    };

    f.db.reauctionAttempt.findMany.mockResolvedValue([
      purchase,
      { ...purchase },
    ]);

    await expect(f.read()).rejects.toThrow(
      'invalid historical request purchase',
    );
  });

  it('rejects historical purchases with unresolved timestamps', async () => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    f.db.reauctionAttempt.findMany.mockResolvedValue([{
      auctionPlayerId: player.id,
      roundId: f.request.roundId,
      completedAt: null,
    }]);

    await expect(f.read()).rejects.toThrow(
      'invalid historical request purchase',
    );
  });


  async function multiRoundRequestFixture() {
    const f = requestReviewFixture();

    const player = f.players.find(
      row => row.status === 'UNSOLD',
    );

    if (!player) {
      throw new Error('Missing original unsold fixture');
    }

    f.request.auctionPlayerId = player.id;
    f.request.teamId = f.teams[0].id;

    const rounds = await f.db.reauctionRound.findMany();
    const first = rounds[0];

    if (!first || first.completedAt === null) {
      throw new Error('Missing completed round fixture');
    }

    const second = {
      id: id(952),
      auctionId,
      status: 'COMPLETED',
      createdAt: new Date(
        first.completedAt.getTime() + 1000,
      ),
      finalizedAt: new Date(
        first.completedAt.getTime() + 10000,
      ),
      completedAt: new Date(
        first.completedAt.getTime() + 40000,
      ),
    };

    f.db.reauctionRound.findMany.mockResolvedValue([
      first,
      second,
    ]);

    f.db.reauctionRound.count.mockImplementation(
      async (...args: unknown[]) => {
        const query = args[0] as {
          where?: {
            status?: unknown;
            OR?: unknown;
          };
        } | undefined;

        return query?.where?.status === 'COMPLETED'
          && !query.where.OR ? 2 : 0;
      },
    );

    f.history.roundCount = 2;
    f.history.completedRoundCount = 2;

    mocks.history.mockResolvedValue(f.history);

    return { ...f, player, first, second };
  }

  it.each([false, true])(
    'rejects requests after an earlier purchase; withdrawn=%s',
    async withdrawn => {
      const f = await multiRoundRequestFixture();

      f.request.roundId = f.second.id;

      f.request.createdAt = new Date(
        f.second.createdAt.getTime() + 1,
      );

      f.request.updatedAt = new Date(
        f.request.createdAt.getTime() + 1,
      );

      f.request.withdrawnAt = withdrawn
        ? f.request.updatedAt
        : null;

      f.db.reauctionAttempt.findMany.mockResolvedValue([{
        auctionPlayerId: f.player.id,
        roundId: f.first.id,
        completedAt: f.first.completedAt,
      }]);

      await expect(f.read()).rejects.toThrow(
        'request follows historical purchase',
      );
    },
  );

  it('preserves requests before purchases in subsequent rounds', async () => {
    const f = await multiRoundRequestFixture();

    f.db.reauctionAttempt.findMany.mockResolvedValue([{
      auctionPlayerId: f.player.id,
      roundId: f.second.id,
      completedAt: f.second.completedAt,
    }]);

    await expect(f.read()).resolves.toBeDefined();
  });

  it('preserves requests before purchases in the same round', async () => {
    const f = await multiRoundRequestFixture();

    f.db.reauctionAttempt.findMany.mockResolvedValue([{
      auctionPlayerId: f.player.id,
      roundId: f.first.id,
      completedAt: f.first.completedAt,
    }]);

    await expect(f.read()).resolves.toBeDefined();
  });

  it('rejects purchases referencing unknown historical rounds', async () => {
    const f = await multiRoundRequestFixture();

    f.db.reauctionAttempt.findMany.mockResolvedValue([{
      auctionPlayerId: f.player.id,
      roundId: id(999),
      completedAt: f.first.completedAt,
    }]);

    await expect(f.read()).rejects.toThrow(
      'invalid historical request purchase',
    );
  });

  it('fails closed when historical purchase queries fail', async () => {
    const f = await multiRoundRequestFixture();

    f.db.reauctionAttempt.findMany.mockRejectedValue(
      new Error('Historical purchase query unavailable'),
    );

    await expect(f.read()).rejects.toThrow(
      'Historical purchase query unavailable',
    );
  });

  it('rejects inconsistent private request round counts', async () => {
    const f = reviewFixture();

    f.db.reauctionRound.findMany.mockResolvedValue([]);

    await expect(f.read()).rejects.toThrow(
      'request history round count mismatch',
    );

    expect(f.db.reauctionRequest.findMany).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: id(999) },
    { roundId: id(999) },
    { teamId: id(999) },
    { auctionPlayerId: id(999) },
    { createdAt: 'BEFORE_ROUND' },
    { updatedAt: 'AFTER_FINALIZATION' },
    { withdrawnAt: 'AFTER_UPDATE' },
  ])('rejects corrupted private request history %j', async override => {
    const f = requestReviewFixture();

    const player = f.players.find(row => row.status === 'UNSOLD');

    if (!player) throw new Error('Missing original unsold fixture');

    const rounds = await f.db.reauctionRound.findMany();
    const round = rounds[0];

    if (!round || round.finalizedAt === null) {
      throw new Error('Missing finalized round fixture');
    }

    const invalid = { ...override };

    const resolvedOverride = Object.fromEntries(
      Object.entries(invalid).map(([key, value]) => {
        if (value === 'BEFORE_ROUND') {
          return [
            key,
            new Date(round.createdAt.getTime() - 1),
          ];
        }

        if (value === 'AFTER_FINALIZATION') {
          return [
            key,
            new Date(round.finalizedAt!.getTime() + 1),
          ];
        }

        if (value === 'AFTER_UPDATE') {
          return [
            key,
            new Date(f.request.updatedAt.getTime() + 1),
          ];
        }

        return [key, value];
      }),
    );

    Object.assign(f.request, {
      auctionPlayerId: player.id,
      teamId: f.teams[0].id,
    }, resolvedOverride);

    await expect(f.read()).rejects.toThrow(
      'Invalid reauction request history',
    );
  });

  it('fails closed when private request history cannot be loaded', async () => {
    const f = reviewFixture();

    f.db.reauctionRequest.findMany.mockRejectedValue(
      new Error('private request history unavailable'),
    );

    await expect(f.read()).rejects.toThrow(
      'private request history unavailable',
    );
  });

  it('uses the dedicated final-review snapshot loader', async () => {
    const f = reviewFixture();
    await f.read();

    expect(mocks.finalReviewSnapshots).toHaveBeenCalled();
    expect(mocks.snapshots).not.toHaveBeenCalled();
    expect(mocks.pausedSnapshots).not.toHaveBeenCalled();
  });


  function cancelledReviewFixture() {
    const f = reviewFixture();

    f.db.reauctionRound.count.mockImplementation(
      async (...args: unknown[]) => {
        const query = args[0] as {
          where?: { status?: unknown; OR?: unknown };
        } | undefined;

        return query?.where?.status === 'CANCELLED'
          && !query.where.OR ? 1 : 0;
      },
    );

    return f;
  }


  it('preserves original accounting after a cancelled reauction', async () => {
    const f = cancelledReviewFixture();

    // Both teams must have legitimate original purchases.
    // Cancellation itself contributes no purchases.
    const originalWinningBids = f.teams.map((team, index) => {
      const player = f.players[index];

      if (
        !player ||
        player.status !== 'UNSOLD' ||
        player.biddingStartedAt === null ||
        player.biddingEndsAt === null ||
        player.completedAt === null
      ) {
        throw new Error('Invalid original purchase fixture');
      }

      Object.assign(player, {
        status: 'SOLD',
        teamId: team.id,
        soldPrice: player.basePrice,
      });

      return {
        id: id(960 + index),
        auctionId,
        auctionPlayerId: player.id,
        reauctionAttemptId: null,
        teamId: team.id,
        amount: player.basePrice,
        status: 'VALID' as const,
        createdAt: player.biddingStartedAt,
      };
    });

    f.db.auctionPlayer.findMany.mockResolvedValue(f.players);
    f.db.bid.findMany.mockResolvedValue(originalWinningBids);

    expect(originalWinningBids).toHaveLength(2);
    expect(f.players.filter(
      row => row.status === 'SOLD',
    )).toHaveLength(2);


    // Cancellation must not retain deductions from the
    // completed-reauction fixture.
    for (const team of f.teams) {
      const purchases = f.players.filter(
        row => row.status === 'SOLD' &&
          row.teamId === team.id,
      );

      const spent = purchases.reduce(
        (sum, row) => {
          if (row.soldPrice === null) {
            throw new Error('Missing original sold price');
          }

          return sum.plus(row.soldPrice);
        },
        new Prisma.Decimal(0),
      );

      team.remainingPurse = team.totalPurse.minus(spent);
    }


    const rounds = await f.db.reauctionRound.findMany();

    expect(rounds).toHaveLength(1);

    f.db.reauctionRound.findMany.mockResolvedValue([{
      ...rounds[0],
      status: 'CANCELLED',
      finalizedAt: null,
    }]);

    mocks.history.mockImplementation(async (_tx, input) => {
      const accounting = reconcileFreshSquadReauctionAccounting({
        originalResults: input.originalResults,
        attempts: [],
        teams: input.teams,
      });

      return {
        auctionId,
        roundCount: 1,
        completedRoundCount: 0,
        currentDraftId: null,
        currentFinalizedId: null,
        currentActiveId: null,
        finalizedQueue: [],
        activeState: null,
        attemptCount: 0,
        verifiedBids: [],
        accounting,
        remainingUnsoldPlayerIds:
          input.originalResults.filter(
            (row: { status: string }) =>
              row.status === 'UNSOLD',
          ).map(
            (row: { auctionPlayerId: string }) =>
              row.auctionPlayerId,
          ),
      };
    });

    const result = await f.read();

    expect(result.auctionId).toBe(auctionId);
    expect(result.completedTeamCount).toBe(
      result.totalTeamCount,
    );
    expect(result.activeState).toBeNull();
    expect(result.finalizedQueue).toEqual([]);
    expect(result.eligible).toEqual([]);
    expect(result.trustedTeams).toHaveLength(2);
    expect(result.trustedTeams.every(
      team => team.completed,
    )).toBe(true);
    expect(result.unsoldPlayerCount).toBe(
      f.players.filter(row => row.status === 'UNSOLD').length,
    );

    expect(mocks.history).toHaveBeenCalledTimes(1);
  });

  it('routes cancelled-only history to the authoritative verifier', async () => {
    const f = cancelledReviewFixture();

    mocks.history.mockRejectedValue(
      new Error('cancelled history verification sentinel'),
    );

    await expect(f.read()).rejects.toThrow(
      'cancelled history verification sentinel',
    );

    expect(mocks.history).toHaveBeenCalledTimes(1);

    expect(mocks.history).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        auctionId,
        allowCurrentDraft: false,
      }),
    );
  });

  it('rejects final review when no terminal round history exists', async () => {
    const f = reviewFixture();

    f.db.reauctionRound.count.mockResolvedValue(0);

    await expect(f.read()).rejects.toThrow(
      'unresolved or missing final review history',
    );

    expect(mocks.history).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, NaN, Infinity])(
    'rejects invalid cancelled round count %s',
    async invalidCount => {
      const f = cancelledReviewFixture();

      f.db.reauctionRound.count.mockImplementation(
        async (...args: unknown[]) => {
          const query = args[0] as {
            where?: { status?: unknown };
          } | undefined;

          return query?.where?.status === 'CANCELLED'
            ? invalidCount : 0;
        },
      );

      await expect(f.read()).rejects.toThrow(
        'invalid cancelled round count',
      );

      expect(mocks.history).not.toHaveBeenCalled();
    },
  );

  it.each([
    { roundCount: 0 },
    { roundCount: 2 },
    { completedRoundCount: 1 },
    { currentDraftId: id(950) },
    { currentFinalizedId: id(950) },
    { currentActiveId: id(950) },
    { activeState: {} },
    { finalizedQueue: [{}] },
  ])(
    'rejects inconsistent cancelled history: %j',
    async override => {
      const f = cancelledReviewFixture();

      mocks.history.mockResolvedValue({
        auctionId,
        roundCount: 1,
        completedRoundCount: 0,
        currentDraftId: null,
        currentFinalizedId: null,
        currentActiveId: null,
        finalizedQueue: [],
        activeState: null,
        attemptCount: 0,
        verifiedBids: [],
        remainingUnsoldPlayerIds: [],
        accounting: f.teams.map(team => ({
          teamId: team.id,
          squadSize: 0,
          overseasPlayers: 0,
          spentMinor: 0n,
          remainingMinor: 100000n,
          purchasedPlayerIds: [],
        })),
        ...override,
      });

      await expect(f.read()).rejects.toThrow(
        'historical accounting identity mismatch',
      );

      expect(mocks.history).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects late round records in cancelled-only history', async () => {
    const f = cancelledReviewFixture();

    f.db.reauctionRound.count.mockImplementation(
      async (...args: unknown[]) => {
        const query = args[0] as {
          where?: { status?: unknown; OR?: unknown };
        } | undefined;

        if (query?.where?.OR) return 1;

        return query?.where?.status === 'CANCELLED'
          ? 1 : 0;
      },
    );

    await expect(f.read()).rejects.toThrow(
      'auction history extends beyond final review entry',
    );

    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects unresolved attempts in cancelled-only history', async () => {
    const f = cancelledReviewFixture();

    f.db.reauctionAttempt.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);

    await expect(f.read()).rejects.toThrow(
      'unresolved or missing final review history',
    );

    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects attempts recorded after final review began', async () => {
    const f = reviewFixture();

    f.db.reauctionAttempt.count.mockResolvedValue(1);

    await expect(f.read()).rejects.toThrow();

    expect(f.db.reauctionAttempt.count).toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects bids recorded after final review began', async () => {
    const f = reviewFixture();

    f.db.bid.count.mockResolvedValue(1);

    await expect(f.read()).rejects.toThrow();

    expect(f.db.bid.count).toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('rejects final review with an incomplete squad', async () => {
    const f = reviewFixture();

    f.teams[1].squadCompletedAt = null;
    f.teams[1].squadCompletionSource = null;

    f.db.auctionTeam.findMany.mockResolvedValue(f.teams);

    await expect(f.read()).rejects.toThrow(
      'incomplete final review accounting',
    );

    expect(mocks.history).toHaveBeenCalled();
  });

  it('rejects inconsistent historical purse accounting', async () => {
    const f = reviewFixture();
    f.teams[0].remainingPurse = money('799.00');

    await expect(f.read()).rejects.toThrow();
    expect(mocks.history).toHaveBeenCalled();
  });

  it('rejects historical accounting from another auction', async () => {
    const f = reviewFixture();
    f.history.auctionId = id(999);

    await expect(f.read()).rejects.toThrow();
    expect(mocks.history).toHaveBeenCalled();
  });

  it('propagates authoritative historical verification failures', async () => {
    const f = reviewFixture();

    mocks.history.mockRejectedValue(
      new Error('Historical integrity failure'),
    );

    await expect(f.read()).rejects.toThrow(
      'Historical integrity failure',
    );
  });
});

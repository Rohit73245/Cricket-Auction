import { readLockedFinalReviewReauctionEligibility } from './fresh-squad-reauction-eligibility-prisma.js';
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
  readOfficialFreshSquadClosureState,
} from './shared-auction-closure-state.js';

import type {
  FinalReviewClosureTrigger,
} from './shared-auction-closure.policy.js';

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFinalReviewReauctionEligibility: vi.fn(),
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFreshSquadSnapshots: vi.fn(),
  loadBoundLiveFreshSquadSnapshots: vi.fn(),
  loadBoundFinalReviewFreshSquadSnapshots: vi.fn(),
}));

const AUCTION_ID =
  '10000000-0000-4000-8000-000000000001';

const START = Date.parse(
  '2025-01-01T12:00:00.000Z',
);

const END = START + 60_000;

const date = (offset: number) =>
  new Date(START + offset);

const decimal = (value: string) =>
  new Prisma.Decimal(value);

function team(
  id: string,
  code: string,
  remaining: string,
) {
  return {
    id,
    auctionId: AUCTION_ID,
    teamCode: code,
    ownerUserId: `owner-${id}` as string | null,
    totalPurse: decimal('100.00'),
    remainingPurse: decimal(remaining),
    retentionDeduction: decimal('0.00'),
    retentionInitializedAt: null as Date | null,
    squadCompletedAt: date(-80000) as Date | null,
    squadCompletionSource: 'DECLARE' as string | null,
  };
}

function player(
  number: number,
  status: string,
  teamId: string | null,
  price: string | null,
  started: number | null,
) {
  return {
    id: `auction-player-${number}`,
    auctionId: AUCTION_ID,
    playerId: `player-${number}`,
    queueOrder: number,
    status,
    teamId,
    basePrice: decimal('10.00'),
    soldPrice:
      price === null ? null : decimal(price),
    setNumber: null as number | null,
    setCode: null as string | null,
    setAssignmentSource: null as string | null,
    biddingStartedAt:
      started === null ? null : date(started),
    biddingEndsAt:
      started === null ? null : date(started + 30000),
    completedAt:
      started === null ? null : date(started + 30001),
  };
}

function bid(
  id: string,
  playerNumber: number,
  teamId: string,
  amount: string,
  createdAt: number,
) {
  return {
    id,
    auctionId: AUCTION_ID,
    auctionPlayerId: `auction-player-${playerNumber}`,
    teamId,
    amount: decimal(amount),
    status: 'VALID',
    createdAt: date(createdAt),
  };
}

function fixture() {
  const auction = {
    id: AUCTION_ID,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'FINAL_REVIEW',
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    leagueRulesId: null as string | null,
    queueMode: 'ALL_PLAYERS',
    selectedTeams: ['A', 'B'],
    configurationLockedAt: date(-300000),
    queueFinalizedAt: date(-250000),
    currentSetNumber: null as number | null,
    preparationEndsAt: null as Date | null,
    finalReviewStartedAt: date(0),
    finalReviewEndsAt: date(60000),
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null as string | null,
    emergencyPausePlayerId: null as string | null,
  };

  const teams = [
    team('team-a', 'A', '80.00'),
    team('team-b', 'B', '70.00'),
  ];

  const players = [
    player(1, 'SOLD', 'team-a', '20.00', -210000),
    player(2, 'SOLD', 'team-b', '30.00', -170000),
    player(3, 'UNSOLD', null, null, -130000),
    player(4, 'QUEUED', null, null, null),
  ];

  const allocations = players.map(row => ({
    auctionId: AUCTION_ID,
    playerId: row.playerId,
    allocationType: 'AUCTION_POOL',
  }));

  const bids = [
    bid('bid-1', 1, 'team-b', '10.00', -205000),
    bid('bid-2', 1, 'team-a', '20.00', -200000),
    bid('bid-3', 2, 'team-b', '10.00', -165000),
    bid('bid-4', 2, 'team-a', '20.00', -160000),
    bid('bid-5', 2, 'team-b', '30.00', -155000),
  ];

  const snapshot = {
    dataset: { id: 'dataset-1' },
    rulebook: {
      id: 'rulebook-1',
      currency: 'INR',
      teamPurse: '100.00',
      minimumSquadSize: 1,
      maximumSquadSize: 2 as number | null,
      maximumOverseasPlayers: 1 as number | null,
      minimumLocalPlayers: null as number | null,
      minimumUnder22Players: null as number | null,
      bidIncrements: {
        mode: 'FIXED_EXACT',
        tiers: [
          { below: 100, increment: 10 },
        ],
        aboveLastTier: {
          mode: 'FIXED',
          increment: 10,
        },
      },
    },
    teams: [
      { teamCode: 'A' },
      { teamCode: 'B' },
    ],
    players: players.map((row, index) => ({
      playerId: row.playerId,
      basePrice: '10.00' as string | null,
      isOverseas: (index === 1) as boolean | null,
    })),
  };

  vi.mocked(
    loadBoundFinalReviewFreshSquadSnapshots,
  ).mockReset().mockResolvedValue(
    snapshot as unknown as Awaited<
      ReturnType<
        typeof loadBoundFinalReviewFreshSquadSnapshots
      >
    >,
  );

  const tx = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn(),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(teams),
      updateMany: vi.fn(),
    },
    auctionRetainedPlayer: {
      count: vi.fn().mockResolvedValue(0),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue(allocations),
      updateMany: vi.fn(),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(players),
      updateMany: vi.fn(),
    },
    reauctionAttempt: {
      count: vi.fn(async () => 0),
    },
    reauctionRequest: {
      count: vi.fn(async () => 0),
    },
    reauctionRound: {
      count: vi.fn(async () => 0),
    },
    bid: {
      findMany: vi.fn().mockResolvedValue(bids),
      updateMany: vi.fn(),
    },
  };

  const transaction =
    tx as unknown as Prisma.TransactionClient;

  function read(
    trigger: FinalReviewClosureTrigger = 'HOST_REQUEST',
    now = START,
  ) {
    return readOfficialFreshSquadClosureState(
      transaction,
      AUCTION_ID,
      trigger,
      new Date(now),
    );
  }

  return {
    auction,
    teams,
    players,
    bids,
    allocations,
    snapshot,
    tx,
    transaction,
    read,
  };
}

describe('Official Fresh Squad closure integrity reader', () => {

  it.each([-1, 1.5, NaN, Infinity])(
    'rejects invalid reauction round count %s',
    async count => {
      const f = fixture();

      f.tx.reauctionRound.count.mockResolvedValue(count);

      await expect(f.read()).rejects.toThrow(
        'invalid reauction round count',
      );
    },
  );

  it.each(['reauctionAttempt', 'reauctionRequest'] as const)(
    'rejects orphan records in %s without rounds',
    async model => {
      const f = fixture();

      f.tx[model].count.mockResolvedValue(1);

      await expect(f.read()).rejects.toThrow(
        'unexpected reauction records without rounds',
      );
    },
  );

  it.each(['reauctionAttempt', 'reauctionRequest'] as const)(
    'checks all related references in %s without rounds',
    async model => {
      const f = fixture();

      await f.read();

      expect(f.tx[model].count).toHaveBeenCalledWith({
        where: {
          OR: [
            { auctionId: AUCTION_ID },
            {
              auctionPlayerId: {
                in: f.players.map(player => player.id),
              },
            },
            {
              teamId: {
                in: f.teams.map(team => team.id),
              },
            },
          ],
        },
      });
    },
  );


  it('verifies the complete persisted closure state', async () => {
    const f = fixture();

    const result = await f.read();

    expect(result.auctionId).toBe(AUCTION_ID);
    expect(result.datasetId).toBe('dataset-1');
    expect(result.rulebookId).toBe('rulebook-1');

    expect(result.totalTeamCount).toBe(2);
    expect(result.totalPlayerCount).toBe(4);

    expect(result.soldPlayerIds).toEqual([
      'auction-player-1',
      'auction-player-2',
    ]);

    expect(result.unsoldPlayerIds).toEqual([
      'auction-player-3',
    ]);

    expect(result.unpresentedPlayerIds).toEqual([
      'auction-player-4',
    ]);

    expect(result.squads).toEqual([
      {
        teamId: 'team-a',
        teamCode: 'A',
        squadSize: 1,
        overseasCount: 0,
        spent: 2000n,
        remainingPurse: 8000n,
      },
      {
        teamId: 'team-b',
        teamCode: 'B',
        squadSize: 1,
        overseasCount: 1,
        spent: 3000n,
        remainingPurse: 7000n,
      },
    ]);
  });

  it('uses the restricted bound snapshot loader', async () => {
    const f = fixture();

    await f.read();

    expect(
      loadBoundFinalReviewFreshSquadSnapshots,
    ).toHaveBeenCalledExactlyOnceWith(
      f.transaction,
      AUCTION_ID,
    );
  });

  it('does not modify auction records', async () => {
    const f = fixture();

    await f.read();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();

    expect(
      f.tx.auctionTeam.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.auctionPlayer.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      f.tx.auctionPlayerAllocation.updateMany,
    ).not.toHaveBeenCalled();

    expect(f.tx.bid.updateMany).not.toHaveBeenCalled();
  });

  it('returns immutable accounting results', async () => {
    const result = await fixture().read();

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.soldPlayerIds)).toBe(true);
    expect(Object.isFrozen(result.unsoldPlayerIds)).toBe(true);

    expect(
      Object.isFrozen(result.unpresentedPlayerIds),
    ).toBe(true);

    expect(Object.isFrozen(result.squads)).toBe(true);
    expect(Object.isFrozen(result.squads[0])).toBe(true);
  });

  it('permits automatic closure at the exact deadline', async () => {
    const result = await fixture().read(
      'AUTOMATIC',
      END,
    );

    expect(result.trigger).toBe('AUTOMATIC');
  });

  it('permits automatic closure after the deadline', async () => {
    await expect(
      fixture().read('AUTOMATIC', END + 1000),
    ).resolves.toBeDefined();
  });

  it('rejects automatic closure one millisecond early', async () => {
    const f = fixture();

    await expect(
      f.read('AUTOMATIC', END - 1),
    ).rejects.toThrow('deadline has not elapsed');

    expect(
      f.tx.auctionPlayer.findMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects missing auction identity', async () => {
    const f = fixture();

    await expect(
      readOfficialFreshSquadClosureState(
        f.transaction,
        '',
        'HOST_REQUEST',
        new Date(START),
      ),
    ).rejects.toThrow('invalid auction identity');
  });

  it('propagates bound snapshot verification failure', async () => {
    const f = fixture();

    vi.mocked(
      loadBoundFinalReviewFreshSquadSnapshots,
    ).mockRejectedValueOnce(
      new Error('Bound dataset digest mismatch'),
    );

    await expect(f.read()).rejects.toThrow(
      'Bound dataset digest mismatch',
    );

    expect(
      f.tx.auction.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('rejects a missing auction', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValue(null);

    await expect(f.read()).rejects.toThrow();
  });

  it('checks cross-auction references during reads', async () => {
    const f = fixture();

    await f.read();

    expect(
      f.tx.auctionPlayer.findMany,
    ).toHaveBeenCalledWith({
      where: {
        OR: [
          { auctionId: AUCTION_ID },
          {
            teamId: {
              in: ['team-a', 'team-b'],
            },
          },
        ],
      },
    });

    expect(
      f.tx.bid.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { auctionId: AUCTION_ID },
            {
              auctionPlayerId: {
                in: f.players.map(row => row.id),
              },
            },
            {
              teamId: {
                in: ['team-a', 'team-b'],
              },
            },
          ],
        },
      }),
    );
  });

  it('accepts verified automatic maximum completion', async () => {
    const f = fixture();

    f.snapshot.rulebook.maximumSquadSize = 1;

    for (const row of f.teams) {
      row.squadCompletionSource = 'AUTO_MAXIMUM';
    }

    await expect(f.read()).resolves.toBeDefined();
  });

  it('reconciles fractional monetary minor units exactly', async () => {
    const f = fixture();

    f.snapshot.players[0].basePrice = '10.25';

    f.players[0].basePrice = decimal('10.25');
    f.players[0].soldPrice = decimal('20.25');

    f.bids[0].amount = decimal('10.25');
    f.bids[1].amount = decimal('20.25');

    f.teams[0].remainingPurse = decimal('79.75');

    const result = await f.read();

    expect(result.squads[0].spent).toBe(2025n);
    expect(result.squads[0].remainingPurse).toBe(7975n);
  });

  it('ignores invalidated bids when identifying the winner', async () => {
    const f = fixture();

    f.bids.push({
      ...bid(
        'invalid-bid',
        1,
        'team-b',
        '50.00',
        -195000,
      ),
      status: 'INVALID',
    });

    const result = await f.read();

    expect(result.squads[0].spent).toBe(2000n);
  });

  it('accepts valid set-wise inventory metadata', async () => {
    const f = fixture();

    f.auction.queueMode = 'SET_WISE';

    for (const row of f.players) {
      row.setNumber = 1;
      row.setCode = 'SET-1';
      row.setAssignmentSource = 'OFFICIAL';
    }

    await expect(f.read()).resolves.toBeDefined();
  });

  type Fixture = ReturnType<typeof fixture>;

  const corruptions: ReadonlyArray<
    [string, (f: Fixture) => void]
  > = [
    ['different dataset binding', f => {
      f.auction.datasetId = 'other-dataset';
    }],
    ['different rulebook binding', f => {
      f.auction.rulebookId = 'other-rulebook';
    }],
    ['paused auction', f => {
      f.auction.status = 'PAUSED';
    }],
    ['completed auction', f => {
      f.auction.status = 'COMPLETED';
    }],
    ['incorrect auction phase', f => {
      f.auction.phase = 'BIDDING';
    }],
    ['unsupported queue mode', f => {
      f.auction.queueMode = 'OTHER';
    }],
    ['unsupported local player requirement', f => {
      f.snapshot.rulebook.minimumLocalPlayers = 1;
    }],
    ['unsupported age requirement', f => {
      f.snapshot.rulebook.minimumUnder22Players = 1;
    }],
    ['duplicate selected team', f => {
      f.auction.selectedTeams = ['A', 'A'];
    }],
    ['unknown selected team', f => {
      f.auction.selectedTeams = ['A', 'C'];
    }],
    ['missing participating team', f => {
      f.teams.pop();
    }],
    ['duplicate participating team ID', f => {
      f.teams[1].id = f.teams[0].id;
    }],
    ['duplicate participating team code', f => {
      f.teams[1].teamCode = 'A';
    }],
    ['foreign participating team', f => {
      f.teams[0].auctionId = 'foreign-auction';
    }],
    ['missing team owner', f => {
      f.teams[0].ownerUserId = null;
    }],
    ['incorrect initial purse', f => {
      f.teams[0].totalPurse = decimal('101.00');
    }],
    ['unexpected retention deduction', f => {
      f.teams[0].retentionDeduction = decimal('1.00');
    }],
    ['unexpected retention initialization', f => {
      f.teams[0].retentionInitializedAt = date(-1000);
    }],
    ['missing squad completion timestamp', f => {
      f.teams[0].squadCompletedAt = null;
    }],
    ['future squad completion timestamp', f => {
      f.teams[0].squadCompletedAt = date(1000);
    }],
    ['unknown squad completion source', f => {
      f.teams[0].squadCompletionSource = 'INVALID';
    }],
    ['missing squad completion source', f => {
      f.teams[0].squadCompletionSource = null;
    }],
    ['false automatic maximum completion', f => {
      f.teams[0].squadCompletionSource = 'AUTO_MAXIMUM';
    }],
    ['squad below minimum size', f => {
      f.snapshot.rulebook.minimumSquadSize = 2;
    }],
    ['squad above overseas limit', f => {
      f.snapshot.rulebook.maximumOverseasPlayers = 0;
    }],
    ['unresolved overseas eligibility', f => {
      f.snapshot.players[1].isOverseas = null;
    }],
    ['incorrect remaining purse', f => {
      f.teams[0].remainingPurse = decimal('80.01');
    }],
    ['remaining purse above initial purse', f => {
      f.teams[0].remainingPurse = decimal('101.00');
    }],
    ['unexpected retained player', f => {
      f.tx.auctionRetainedPlayer.count.mockResolvedValue(1);
    }],
    ['missing allocation', f => {
      f.allocations.pop();
    }],
    ['duplicate player allocation', f => {
      f.allocations[1].playerId =
        f.allocations[0].playerId;
    }],
    ['foreign player allocation', f => {
      f.allocations[0].auctionId = 'foreign-auction';
    }],
    ['unsupported allocation type', f => {
      f.allocations[0].allocationType = 'RETAINED';
    }],
    ['allocation outside verified dataset', f => {
      f.allocations[0].playerId = 'unknown-player';
    }],
    ['missing finalized player', f => {
      f.players.pop();
    }],
    ['foreign finalized player', f => {
      f.players[0].auctionId = 'foreign-auction';
    }],
    ['duplicate auction player ID', f => {
      f.players[1].id = f.players[0].id;
    }],
    ['duplicate underlying player', f => {
      f.players[1].playerId = f.players[0].playerId;
    }],
    ['duplicate queue position', f => {
      f.players[1].queueOrder = 1;
    }],
    ['invalid queue position', f => {
      f.players[0].queueOrder = 0;
    }],
    ['queue position beyond inventory', f => {
      f.players[0].queueOrder = 99;
    }],
    ['missing verified base price', f => {
      f.snapshot.players[0].basePrice = null;
    }],
    ['incorrect base price', f => {
      f.players[0].basePrice = decimal('11.00');
    }],
    ['unexpected all-players set metadata', f => {
      f.players[0].setNumber = 1;
    }],
    ['missing set-wise metadata', f => {
      f.auction.queueMode = 'SET_WISE';
    }],
    ['unresolved live player', f => {
      f.players[3].status = 'LIVE';
    }],
    ['unsupported player status', f => {
      f.players[3].status = 'OTHER';
    }],
    ['unpresented player has ownership', f => {
      f.players[3].teamId = 'team-a';
    }],
    ['unpresented player has sale price', f => {
      f.players[3].soldPrice = decimal('20.00');
    }],
    ['unpresented player has bidding history', f => {
      f.players[3].biddingStartedAt = date(-1000);
    }],
    ['unpresented player has completion timestamp', f => {
      f.players[3].completedAt = date(-1000);
    }],
    ['sold player missing team', f => {
      f.players[0].teamId = null;
    }],
    ['sold player references foreign team', f => {
      f.players[0].teamId = 'foreign-team';
    }],
    ['sold player missing sale price', f => {
      f.players[0].soldPrice = null;
    }],
    ['sale below base price', f => {
      f.players[0].soldPrice = decimal('9.00');
    }],
    ['sold player missing settlement timestamp', f => {
      f.players[0].completedAt = null;
    }],
    ['settlement before bidding expires', f => {
      f.players[0].completedAt = date(-180001);
    }],
    ['settlement after final review begins', f => {
      f.players[0].completedAt = date(1);
    }],
    ['settlement after squad completion', f => {
      f.teams[0].squadCompletedAt = date(-200000);
    }],
    ['unsold player has team ownership', f => {
      f.players[2].teamId = 'team-a';
    }],
    ['unsold player has sale price', f => {
      f.players[2].soldPrice = decimal('10.00');
    }],
    ['foreign auction bid', f => {
      f.bids[0].auctionId = 'foreign-auction';
    }],
    ['foreign team bid', f => {
      f.bids[0].teamId = 'foreign-team';
    }],
    ['foreign player bid', f => {
      f.bids[0].auctionPlayerId = 'unknown-player';
    }],
    ['duplicate bid ID', f => {
      f.bids[1].id = f.bids[0].id;
    }],
    ['bid on unpresented player', f => {
      f.bids[0].auctionPlayerId = 'auction-player-4';
    }],
    ['invalid bid timestamp', f => {
      f.bids[0].createdAt = new Date(NaN);
    }],
    ['bid after settlement', f => {
      f.bids[0].createdAt = date(-1000);
    }],
    ['unsupported bid status', f => {
      f.bids[0].status = 'OTHER';
    }],
    ['accepted bid below base price', f => {
      f.bids[0].amount = decimal('9.00');
    }],
    ['missing accepted winning bid', f => {
      f.bids[1].status = 'INVALID';
    }],
    ['winning bid belongs to different team', f => {
      f.bids[1].teamId = 'team-b';
    }],
    ['winning bid differs from sale price', f => {
      f.bids[1].amount = decimal('21.00');
    }],
    ['accepted bid for unsold player', f => {
      f.bids.push(
        bid(
          'unsold-bid',
          3,
          'team-a',
          '10.00',
          -125000,
        ),
      );
    }],
  ];

  it.each(corruptions)(
    'rejects %s without writing records',
    async (_name, corrupt) => {
      const f = fixture();

      corrupt(f);

      await expect(f.read()).rejects.toThrow();

      expect(
        f.tx.auction.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.auctionPlayer.updateMany,
      ).not.toHaveBeenCalled();

      expect(
        f.tx.auctionTeam.updateMany,
      ).not.toHaveBeenCalled();
    },
  );
});


describe('Reauction-aware closure accounting', () => {
  const historicalReader = vi.mocked(
    readLockedFinalReviewReauctionEligibility,
  );

  function historyFixture() {
    const f = fixture();

    historicalReader.mockReset();

    f.tx.reauctionRound.count.mockResolvedValue(1);

    // Original inventory has been fully presented.
    Object.assign(f.players[3], {
      status: 'UNSOLD',
      biddingStartedAt: date(-70000),
      biddingEndsAt: date(-40000),
      completedAt: date(-39999),
    });

    // Team A purchased player 3 during a later reauction.
    f.teams[0].remainingPurse = decimal('70.00');
    f.teams[0].squadCompletedAt = date(-10000);

    const history = {
      auctionId: AUCTION_ID,
      totalTeamCount: 2,
      completedTeamCount: 2,
      activeState: null,
      finalizedQueue: [] as unknown[],
      trustedTeams: [
        {
          teamId: 'team-a',
          completed: true,
          remainingPurse: '70.00',
          currentSquadSize: 2,
          currentOverseasPlayers: 0,
        },
        {
          teamId: 'team-b',
          completed: true,
          remainingPurse: '70.00',
          currentSquadSize: 1,
          currentOverseasPlayers: 1,
        },
      ],
    };

    historicalReader.mockResolvedValue(
      history as unknown as Awaited<
        ReturnType<typeof readLockedFinalReviewReauctionEligibility>
      >,
    );

    return { ...f, history };
  }

  it('includes verified reauction purchases in final squads', async () => {
    const f = historyFixture();
    const result = await f.read();

    expect(result.squads[0]).toMatchObject({
      teamId: 'team-a',
      squadSize: 2,
      overseasCount: 0,
      spent: 3000n,
      remainingPurse: 7000n,
    });

    expect(result.squads[1]).toMatchObject({
      teamId: 'team-b',
      squadSize: 1,
      spent: 3000n,
      remainingPurse: 7000n,
    });

    expect(historicalReader).toHaveBeenCalledTimes(1);
  });

  it('preserves original sold and unsold classifications', async () => {
    const f = historyFixture();
    const result = await f.read();

    expect(result.soldPlayerIds).toEqual([
      'auction-player-1',
      'auction-player-2',
    ]);

    expect(result.unsoldPlayerIds).toEqual([
      'auction-player-3',
      'auction-player-4',
    ]);

    expect(f.players[2].status).toBe('UNSOLD');
    expect(f.players[2].teamId).toBeNull();
    expect(f.players[2].soldPrice).toBeNull();
  });

  it('excludes verified reauction bids from original winners', async () => {
    const f = historyFixture();

    f.bids.push({
      ...bid(
        'reauction-bid-1',
        3,
        'team-a',
        '10.00',
        -20000,
      ),
      reauctionAttemptId: 'reauction-attempt-1',
    } as typeof f.bids[number]);

    const result = await f.read();

    expect(result.squads[0].spent).toBe(3000n);
    expect(result.unsoldPlayerIds).toContain('auction-player-3');
  });

  it('rejects historical accounting from another auction', async () => {
    const f = historyFixture();
    f.history.auctionId = 'different-auction';

    await expect(f.read()).rejects.toThrow(
      'inconsistent reauction closure accounting',
    );
  });

  it('rejects incomplete historical team counts', async () => {
    const f = historyFixture();
    f.history.completedTeamCount = 1;

    await expect(f.read()).rejects.toThrow(
      'inconsistent reauction closure accounting',
    );
  });

  it('rejects unresolved finalized queue entries', async () => {
    const f = historyFixture();
    f.history.finalizedQueue.push({ id: 'unresolved' });

    await expect(f.read()).rejects.toThrow(
      'inconsistent reauction closure accounting',
    );
  });

  it('rejects duplicate historical team identities', async () => {
    const f = historyFixture();
    f.history.trustedTeams[1].teamId = 'team-a';

    await expect(f.read()).rejects.toThrow(
      'invalid combined squad accounting',
    );
  });

  it('rejects incomplete historical squads', async () => {
    const f = historyFixture();
    f.history.trustedTeams[0].completed = false;

    await expect(f.read()).rejects.toThrow(
      'invalid combined squad accounting',
    );
  });

  it('rejects accounting that loses original purchases', async () => {
    const f = historyFixture();
    f.history.trustedTeams[0].currentSquadSize = 0;

    await expect(f.read()).rejects.toThrow(
      'invalid combined squad accounting',
    );
  });

  it('rejects a historical purse exceeding the initial purse', async () => {
    const f = historyFixture();
    f.history.trustedTeams[0].remainingPurse = '101.00';

    await expect(f.read()).rejects.toThrow(
      'invalid combined purse accounting',
    );
  });

  it('rejects historical spending below original purchases', async () => {
    const f = historyFixture();
    f.history.trustedTeams[0].remainingPurse = '90.00';

    await expect(f.read()).rejects.toThrow(
      'invalid combined purse accounting',
    );
  });

  it('rejects a historical purse differing from persisted purse', async () => {
    const f = historyFixture();
    f.history.trustedTeams[0].remainingPurse = '69.00';

    await expect(f.read()).rejects.toThrow();
  });

  it('propagates authoritative history failures', async () => {
    const f = historyFixture();

    historicalReader.mockRejectedValue(
      new Error('Historical integrity failure'),
    );

    await expect(f.read()).rejects.toThrow(
      'Historical integrity failure',
    );
  });

  it('preserves original-only closure without invoking history', async () => {
    const f = fixture();

    historicalReader.mockReset();

    const result = await f.read();

    expect(result.squads[0].spent).toBe(2000n);
    expect(historicalReader).not.toHaveBeenCalled();
  });

  it('rejects reauction bids without verified round history', async () => {
    const f = fixture();

    historicalReader.mockReset();

    f.bids.push({
      ...bid(
        'orphan-reauction-bid',
        3,
        'team-a',
        '10.00',
        -120000,
      ),
      reauctionAttemptId: 'orphan-attempt',
    } as typeof f.bids[number]);

    await expect(f.read()).rejects.toThrow(
      'reauction bid without verified history',
    );

    expect(historicalReader).not.toHaveBeenCalled();
  });
});


describe('Final-review immutable history cutoff', () => {
  it('rejects original player settlement after final review entry', async () => {
    const f = fixture();

    f.players[0].completedAt = date(1000);

    await expect(f.read()).rejects.toThrow(
      'invalid player settlement timestamps',
    );
  });

  it('rejects original bidding activation after final review entry', async () => {
    const f = fixture();

    f.players[0].biddingStartedAt = date(1000);

    await expect(f.read()).rejects.toThrow(
      'invalid player settlement timestamps',
    );
  });

  it('rejects original bidding deadline after final review entry', async () => {
    const f = fixture();

    f.players[0].biddingEndsAt = date(1000);

    await expect(f.read()).rejects.toThrow(
      'invalid player settlement timestamps',
    );
  });

  it('rejects squad completion after final review entry', async () => {
    const f = fixture();

    f.teams[0].squadCompletedAt = date(1000);

    await expect(f.read()).rejects.toThrow(
      'invalid completed team state',
    );
  });

  it('rejects accepted bids after final review entry', async () => {
    const f = fixture();

    f.bids[0].createdAt = date(1000);

    await expect(f.read()).rejects.toThrow(
      'bid history extends beyond final review',
    );
  });
});

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';

import {
  loadBoundLiveFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  readOfficialFreshSquadAllTeamsState,
} from './shared-auction-all-teams-state.js';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundLiveFreshSquadSnapshots: vi.fn(),
}));

const auctionId = 'auction-1';
const playerId = 'player-1';

const lockedAt =
  new Date('2026-12-30T08:00:00.000Z');

const finalizedAt =
  new Date('2026-12-30T08:10:00.000Z');

const startedAt =
  new Date('2026-12-30T09:00:00.000Z');

const deadline =
  new Date('2026-12-30T09:00:30.000Z');

const completedAt =
  new Date('2026-12-30T09:00:31.000Z');

const money = (value: string) =>
  new Prisma.Decimal(value);

const loader = vi.mocked(
  loadBoundLiveFreshSquadSnapshots,
);

function fixture() {
  const auction = {
    id: auctionId,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    configurationLockedAt: lockedAt as Date | null,
    queueFinalizedAt: finalizedAt as Date | null,
    selectedTeams: ['TEAM1', 'TEAM2'] as unknown,
    queueMode: 'ALL_PLAYERS',
    currentSetNumber: null as number | null,
    preparationEndsAt: null as Date | null,
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null as string | null,
    emergencyPausePlayerId: null as string | null,
  };

  const bound = {
    dataset: { id: 'dataset-1' },
    rulebook: {
      id: 'rulebook-1',
      teamPurse: '10000.00',
    },
    teams: [
      { teamCode: 'TEAM1' },
      { teamCode: 'TEAM2' },
    ],
  };

  const teams = [
    {
      id: 'team-1',
      auctionId,
      teamCode: 'TEAM1',
      ownerUserId: 'owner-1' as string | null,
      totalPurse: money('10000.00'),
      retentionDeduction: money('0.00'),
      retentionInitializedAt: null as Date | null,
      squadCompletedAt: completedAt as Date | null,
      squadCompletionSource: 'DECLARE' as string | null,
    },
    {
      id: 'team-2',
      auctionId,
      teamCode: 'TEAM2',
      ownerUserId: 'owner-2' as string | null,
      totalPurse: money('10000.00'),
      retentionDeduction: money('0.00'),
      retentionInitializedAt: null as Date | null,
      squadCompletedAt: completedAt as Date | null,
      squadCompletionSource: 'AUTO_MAXIMUM' as string | null,
    },
  ];

  const live = {
    id: playerId,
    auctionId,
    status: 'LIVE',
    teamId: null as string | null,
    soldPrice: null as Prisma.Decimal | null,
    completedAt: null as Date | null,
    biddingStartedAt: startedAt as Date | null,
    biddingEndsAt: deadline as Date | null,
  };

  const settled = {
    ...live,
    status: 'SOLD',
    teamId: 'team-1' as string | null,
    soldPrice: money('150.00') as Prisma.Decimal | null,
    completedAt: completedAt as Date | null,
  };

  const winner = {
    id: 'bid-1',
    auctionId,
    auctionPlayerId: playerId,
    teamId: 'team-1',
    amount: money('150.00'),
    status: 'VALID',
  };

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
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([live]),
      findFirst: vi.fn().mockResolvedValue(settled),
      updateMany: vi.fn(),
    },
    bid: {
      findFirst: vi.fn().mockResolvedValue(winner),
      create: vi.fn(),
    },
  };

  loader.mockResolvedValue(
    bound as unknown as Awaited<
      ReturnType<typeof loadBoundLiveFreshSquadSnapshots>
    >,
  );

  return {
    auction,
    bound,
    teams,
    live,
    settled,
    winner,
    tx,
  };
}

type Fixture = ReturnType<typeof fixture>;

function read(f: Fixture) {
  return readOfficialFreshSquadAllTeamsState(
    f.tx as unknown as Prisma.TransactionClient,
    auctionId,
  );
}

function readSettled(f: Fixture) {
  return readOfficialFreshSquadAllTeamsState(
    f.tx as unknown as Prisma.TransactionClient,
    auctionId,
    {
      kind: 'POST_SETTLEMENT',
      settledPlayerId: playerId,
    },
  );
}

function prepareSet(f: Fixture) {
  f.auction.phase = 'SET_PREPARATION';
  f.auction.queueMode = 'SET_WISE';
  f.auction.currentSetNumber = 2;
  f.auction.preparationEndsAt = deadline;
  f.tx.auctionPlayer.findMany.mockResolvedValue([]);
}

function prepareSettlement(f: Fixture) {
  f.tx.auctionPlayer.findMany.mockResolvedValue([]);
}

function expectNoWrites(f: Fixture) {
  expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
  expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  expect(f.tx.bid.create).not.toHaveBeenCalled();
}

describe('Trusted all-team completion reader', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('stops activation but defers review for a LIVE player', async () => {
    const f = fixture();

    const result = await read(f);

    expect(result).toMatchObject({
      auctionId,
      phase: 'BIDDING',
      totalTeamCount: 2,
      completedTeamCount: 2,
      incompleteTeamCount: 0,
      allTeamsCompleted: true,
      stopNewPlayerActivation: true,
      hasOutstandingSettlement: true,
      readyForFinalReview: false,
      hasOutstandingRtmObligation: false,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expectNoWrites(f);
  });

  it('continues when one squad is incomplete', async () => {
    const f = fixture();

    f.teams[1].squadCompletedAt = null;
    f.teams[1].squadCompletionSource = null;

    expect(await read(f)).toMatchObject({
      completedTeamCount: 1,
      incompleteTeamCount: 1,
      stopNewPlayerActivation: false,
      readyForFinalReview: false,
    });
  });

  it('continues when both squads are incomplete', async () => {
    const f = fixture();

    for (const team of f.teams) {
      team.squadCompletedAt = null;
      team.squadCompletionSource = null;
    }

    expect(await read(f)).toMatchObject({
      completedTeamCount: 0,
      incompleteTeamCount: 2,
      allTeamsCompleted: false,
    });
  });

  it('verifies the bound snapshot using the same transaction', async () => {
    const f = fixture();

    await read(f);

    expect(loader).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      auctionId,
    );
  });

  it('allows final review during valid set preparation', async () => {
    const f = fixture();

    prepareSet(f);

    expect(await read(f)).toMatchObject({
      phase: 'SET_PREPARATION',
      hasOutstandingSettlement: false,
      readyForFinalReview: true,
    });
  });

  it('allows final review after verified SOLD settlement', async () => {
    const f = fixture();

    prepareSettlement(f);

    expect(await readSettled(f)).toMatchObject({
      allTeamsCompleted: true,
      hasOutstandingSettlement: false,
      readyForFinalReview: true,
    });

    expectNoWrites(f);
  });

  it('allows final review after verified UNSOLD settlement', async () => {
    const f = fixture();

    prepareSettlement(f);

    f.settled.status = 'UNSOLD';
    f.settled.teamId = null;
    f.settled.soldPrice = null;

    f.tx.bid.findFirst.mockResolvedValue(null);

    expect(await readSettled(f)).toMatchObject({
      hasOutstandingSettlement: false,
      readyForFinalReview: true,
    });
  });

  it('uses deterministic accepted-winner ordering', async () => {
    const f = fixture();

    prepareSettlement(f);

    await readSettled(f);

    expect(f.tx.bid.findFirst)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          auctionId,
          auctionPlayerId: playerId,
          status: 'VALID',
        },
        orderBy: [
          { amount: 'desc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
      });
  });

  it('does not treat a LIVE player without bids as settled', async () => {
    const f = fixture();

    f.tx.bid.findFirst.mockResolvedValue(null);

    expect(await read(f)).toMatchObject({
      hasOutstandingSettlement: true,
      readyForFinalReview: false,
    });
  });

  it('does not depend on participating team ordering', async () => {
    const f = fixture();

    f.teams.reverse();

    expect(await read(f)).toMatchObject({
      completedTeamCount: 2,
      allTeamsCompleted: true,
    });
  });

  it('propagates snapshot verification failure', async () => {
    const f = fixture();

    loader.mockRejectedValue(
      new Error('Snapshot verification failed'),
    );

    await expect(read(f)).rejects.toThrow(
      'Snapshot verification failed',
    );

    expect(f.tx.auction.findUnique)
      .not.toHaveBeenCalled();

    expectNoWrites(f);
  });

  const invalidCases: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'unsupported format',
      change: f => {
        f.auction.format = 'OFFICIAL_RETENTION';
      },
    },
    {
      name: 'unsupported mode',
      change: f => {
        f.auction.mode = 'CUSTOM';
      },
    },
    {
      name: 'incorrect bound dataset',
      change: f => {
        f.auction.datasetId = 'other-dataset';
      },
    },
    {
      name: 'incorrect bound rulebook',
      change: f => {
        f.auction.rulebookId = 'other-rulebook';
      },
    },
    {
      name: 'unlocked configuration',
      change: f => {
        f.auction.configurationLockedAt = null;
      },
    },
    {
      name: 'unfinalized queue',
      change: f => {
        f.auction.queueFinalizedAt = null;
      },
    },
    {
      name: 'invalid finalization chronology',
      change: f => {
        f.auction.queueFinalizedAt = new Date(0);
      },
    },
    {
      name: 'paused auction',
      change: f => {
        f.auction.status = 'PAUSED';
      },
    },
    {
      name: 'inconsistent pause metadata',
      change: f => {
        f.auction.emergencyPauseRemainingMs = 1000;
      },
    },
    {
      name: 'unsupported queue mode',
      change: f => {
        f.auction.queueMode = 'UNKNOWN';
      },
    },
    {
      name: 'missing team selection',
      change: f => {
        f.auction.selectedTeams = null;
      },
    },
    {
      name: 'duplicate selected team',
      change: f => {
        f.auction.selectedTeams = ['TEAM1', 'TEAM1'];
      },
    },
    {
      name: 'unverified selected team',
      change: f => {
        f.auction.selectedTeams = ['TEAM1', 'UNKNOWN'];
      },
    },
    {
      name: 'missing participating team',
      change: f => {
        f.teams.pop();
      },
    },
    {
      name: 'unexpected participating team',
      change: f => {
        f.teams[1].teamCode = 'UNKNOWN';
      },
    },
    {
      name: 'duplicate participating team code',
      change: f => {
        f.teams[1].teamCode = 'TEAM1';
      },
    },
    {
      name: 'duplicate database team identifier',
      change: f => {
        f.teams[1].id = 'team-1';
      },
    },
    {
      name: 'cross-auction team',
      change: f => {
        f.teams[1].auctionId = 'other-auction';
      },
    },
    {
      name: 'incorrect team purse',
      change: f => {
        f.teams[1].totalPurse = money('9999.00');
      },
    },
    {
      name: 'unexpected retention deduction',
      change: f => {
        f.teams[1].retentionDeduction = money('1.00');
      },
    },
    {
      name: 'unexpected retention initialization',
      change: f => {
        f.teams[1].retentionInitializedAt = lockedAt;
      },
    },
    {
      name: 'completed team without owner',
      change: f => {
        f.teams[1].ownerUserId = null;
      },
    },
    {
      name: 'inconsistent completion metadata',
      change: f => {
        f.teams[1].squadCompletionSource = null;
      },
    },
    {
      name: 'unexpected retained player',
      change: f => {
        f.tx.auctionRetainedPlayer.count
          .mockResolvedValue(1);
      },
    },
    {
      name: 'missing LIVE player',
      change: f => {
        f.tx.auctionPlayer.findMany.mockResolvedValue([]);
      },
    },
    {
      name: 'multiple LIVE players',
      change: f => {
        f.tx.auctionPlayer.findMany.mockResolvedValue([
          f.live,
          { ...f.live, id: 'player-2' },
        ]);
      },
    },
    {
      name: 'cross-auction LIVE player',
      change: f => {
        f.live.auctionId = 'other-auction';
      },
    },
    {
      name: 'LIVE player already assigned',
      change: f => {
        f.live.teamId = 'team-1';
      },
    },
    {
      name: 'invalid LIVE deadline',
      change: f => {
        f.live.biddingEndsAt = startedAt;
      },
    },
    {
      name: 'unexpected preparation deadline',
      change: f => {
        f.auction.preparationEndsAt = deadline;
      },
    },
  ];

  it.each(invalidCases)(
    'rejects $name',
    async ({ change }) => {
      const f = fixture();

      change(f);

      await expect(read(f)).rejects.toThrow();

      expectNoWrites(f);
    },
  );

  const invalidSettlements: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'unresolved LIVE player',
      change: f => {
        f.tx.auctionPlayer.findMany
          .mockResolvedValue([f.live]);
      },
    },
    {
      name: 'missing settled player',
      change: f => {
        f.tx.auctionPlayer.findFirst
          .mockResolvedValue(null);
      },
    },
    {
      name: 'settlement before bidding expiry',
      change: f => {
        f.settled.completedAt = startedAt;
      },
    },
    {
      name: 'incorrect settled player identifier',
      change: f => {
        f.settled.id = 'other-player';
      },
    },
    {
      name: 'invalid settled status',
      change: f => {
        f.settled.status = 'QUEUED';
      },
    },
    {
      name: 'missing accepted winner',
      change: f => {
        f.tx.bid.findFirst.mockResolvedValue(null);
      },
    },
    {
      name: 'incorrect winning team',
      change: f => {
        f.winner.teamId = 'team-2';
      },
    },
    {
      name: 'incorrect winning amount',
      change: f => {
        f.winner.amount = money('151.00');
      },
    },
    {
      name: 'cross-auction winning bid',
      change: f => {
        f.winner.auctionId = 'other-auction';
      },
    },
    {
      name: 'UNSOLD player with accepted bid',
      change: f => {
        f.settled.status = 'UNSOLD';
        f.settled.teamId = null;
        f.settled.soldPrice = null;
      },
    },
  ];

  it.each(invalidSettlements)(
    'rejects post-settlement $name',
    async ({ change }) => {
      const f = fixture();

      prepareSettlement(f);
      change(f);

      await expect(readSettled(f)).rejects.toThrow();

      expectNoWrites(f);
    },
  );

  it('rejects post-settlement context during preparation', async () => {
    const f = fixture();

    prepareSet(f);

    await expect(readSettled(f)).rejects.toThrow();
  });

  it('rejects preparation with a LIVE player', async () => {
    const f = fixture();

    prepareSet(f);

    f.tx.auctionPlayer.findMany
      .mockResolvedValue([f.live]);

    await expect(read(f)).rejects.toThrow();
  });

  it('rejects preparation without a valid set number', async () => {
    const f = fixture();

    prepareSet(f);
    f.auction.currentSetNumber = null;

    await expect(read(f)).rejects.toThrow();
  });

  it('rejects preparation without a deadline', async () => {
    const f = fixture();

    prepareSet(f);
    f.auction.preparationEndsAt = null;

    await expect(read(f)).rejects.toThrow();
  });
});

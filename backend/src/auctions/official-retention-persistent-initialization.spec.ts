import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../prisma.service.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundOfficialRetentionSnapshots: vi.fn(),
}));

import { authorizeAuctionTransaction } from './auction-transactional-authorization.js';
import { loadBoundOfficialRetentionSnapshots } from './fresh-squad-bound-snapshot.js';
import { initializePersistentOfficialRetentionDraft } from './official-retention-persistent-initialization.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const RULEBOOK = '10000000-0000-4000-8000-000000000002';
const DATASET = '10000000-0000-4000-8000-000000000003';
const HOST = '10000000-0000-4000-8000-000000000004';
const SESSION = '10000000-0000-4000-8000-000000000005';

const RETAINED = '20000000-0000-4000-8000-000000000001';
const OFFICIAL1 = '20000000-0000-4000-8000-000000000002';
const OFFICIAL2 = '20000000-0000-4000-8000-000000000003';
const NONPARTICIPATING = '20000000-0000-4000-8000-000000000004';

type Row = Record<string, unknown>;
type CreateArgs = { data: Row[] };
type UpdateArgs = { where: Row; data: Row };

const auth = vi.mocked(authorizeAuctionTransaction);
const snapshots = vi.mocked(loadBoundOfficialRetentionSnapshots);

function decimal(value: unknown) {
  return { toFixed: () => String(value) };
}

function fixture(queueMode = 'ALL_PLAYERS') {
  const events: string[] = [];
  const teams: Row[] = [];
  const retained: Row[] = [];
  const players: Row[] = [];

  const auction = {
    id: AUCTION,
    hostUserId: HOST,
    format: 'OFFICIAL_RETENTION',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    rulebookId: RULEBOOK,
    datasetId: DATASET,
    selectedTeams: ['A', 'B'],
    excludedPlayerIds: [] as string[],
    queueMode,
    configurationLockedAt: null as Date | null,
    queueFinalizedAt: null as Date | null,
  };

  const actor = {
    userId: HOST,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: Date.now() + 600000,
    auctionId: AUCTION,
    permission: 'INITIALIZE',
    teamId: null,
  };

  const authenticated = {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    },
  } as AuthenticatedSession;

  const tx = {
    $executeRaw: vi.fn(async () => 0),

    auction: {
      findUnique: vi.fn(async () => ({ ...auction })),
      updateMany: vi.fn(async (args: UpdateArgs) => {
        events.push('lock');
        Object.assign(auction, args.data);
        return { count: 1 };
      }),
    },

    auctionTeam: {
      count: vi.fn(async () => teams.length),
      createMany: vi.fn(async ({ data }: CreateArgs) => {
        events.push('teams');

        teams.push(...data.map((row, index) => ({
          ...row,
          id: `team-${index}`,
          retentionInitializedAt: null,
        })));

        return { count: data.length };
      }),
      findMany: vi.fn(async () => teams.map(row => ({
        ...row,
        totalPurse: decimal(row.totalPurse),
        remainingPurse: decimal(row.remainingPurse),
        retentionDeduction: decimal(row.retentionDeduction),
      }))),
      updateMany: vi.fn(async ({ where, data }: UpdateArgs) => {
        const team = teams.find(row => row.id === where.id);

        if (!team) {
          return { count: 0 };
        }

        events.push(`finalize-${String(team.teamCode)}`);
        Object.assign(team, data);

        return { count: 1 };
      }),
    },

    auctionRetainedPlayer: {
      count: vi.fn(async () => retained.length),
      createMany: vi.fn(async ({ data }: CreateArgs) => {
        events.push('retained');
        retained.push(...data);
        return { count: data.length };
      }),
      findMany: vi.fn(async () => retained.map(row => ({
        ...row,
        salary: decimal(row.salary),
        purseDeduction: decimal(row.purseDeduction),
      }))),
    },

    auctionPlayer: {
      count: vi.fn(async () => players.length),
      createMany: vi.fn(async ({ data }: CreateArgs) => {
        events.push('queue');

        players.push(...data.map(row => ({
          ...row,
          teamId: null,
          soldPrice: null,
        })));

        return { count: data.length };
      }),
      findMany: vi.fn(async () => players.map(row => ({
        ...row,
        basePrice: decimal(row.basePrice),
      }))),
    },

    bid: {
      count: vi.fn(async () => 0),
    },

    auctionPlayerAllocation: {
      count: vi.fn(async () => retained.length + players.length),
      findMany: vi.fn(async () => [
        ...retained.map(row => ({
          auctionId: AUCTION,
          playerId: row.playerId,
          allocationType: 'RETAINED',
        })),
        ...players.map(row => ({
          auctionId: AUCTION,
          playerId: row.playerId,
          allocationType: 'AUCTION_POOL',
        })),
      ]),
    },
  };

  function player(
    playerId: string,
    teamCode: string | null,
    serial: number | null,
  ) {
    return {
      datasetId: DATASET,
      playerId,
      playerName: `Synthetic ${playerId}`,
      role: 'BATTER',
      classification: 'CAPPED',
      isOverseas: false,
      isIndianUncapped: false,
      historicalTeamCode: teamCode,
      officialRetainedTeamCode: teamCode,
      isOfficialAuctionListed: teamCode === null,
      isEligibleReleasedPlayer: false,
      basePrice: teamCode ? null : '3000000.00',
      priceSource: teamCode ? null : 'OFFICIAL',
      officialSerial: serial,
      officialSetNumber: serial ? 1 : null,
      officialSetCode: serial ? 'BA1' : null,
      officialSalary: teamCode ? '15000000.00' : null,
      officialRetentionDeduction:
        teamCode ? '20000000.00' : null,
      sourceEvidence: {},
    };
  }

  const bound = {
    auction: { id: AUCTION },
    dataset: { id: DATASET },
    rulebook: {
      id: RULEBOOK,
      teamPurse: '100000000.00',
      maximumSquadSize: 25,
    },
    teams: ['A', 'B', 'C'].map(code => ({
      datasetId: DATASET,
      teamCode: code,
      teamName: `Team ${code}`,
      officialTotalSpent:
        code === 'B' ? '0.00' : '20000000.00',
      officialRemainingPurse:
        code === 'B' ? '100000000.00' : '80000000.00',
      officialRetainedCount: code === 'B' ? 0 : 1,
      officialOverseasCount: 0,
    })),
    players: [
      player(RETAINED, 'A', null),
      player(NONPARTICIPATING, 'C', null),
      player(OFFICIAL2, null, 2),
      player(OFFICIAL1, null, 1),
    ],
  };

  const transaction = vi.fn(async (
    work: (client: Prisma.TransactionClient) => Promise<unknown>,
  ) => work(tx as unknown as Prisma.TransactionClient));

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaService, '$transaction'>;

  auth.mockResolvedValue(
    actor as Awaited<ReturnType<typeof authorizeAuctionTransaction>>,
  );

  snapshots.mockResolvedValue(
    bound as unknown as Awaited<
      ReturnType<typeof loadBoundOfficialRetentionSnapshots>
    >,
  );

  return {
    actor, auction, bound, tx, events, teams, retained, players,
    execute: () => initializePersistentOfficialRetentionDraft(
      prisma, authenticated, AUCTION,
    ),
  };
}

describe('Official Retention atomic draft persistence', () => {
  beforeEach(() => {
    auth.mockReset();
    snapshots.mockReset();
  });

  it.each(['ALL_PLAYERS', 'SET_WISE'])(
    'initializes through the real queue planner: %s',
    queueMode => {
      const f = fixture(queueMode);

      return f.execute().then(result => {
        expect(result).toEqual({
          auctionId: AUCTION,
          teamCount: 2,
          retainedPlayerCount: 1,
          playerCount: 2,
          allocationCount: 3,
        });

        expect(f.events).toEqual([
          'lock', 'teams', 'retained',
          'finalize-A', 'finalize-B', 'queue',
        ]);

        expect(f.teams[0].remainingPurse).toBe('80000000.00');
        expect(f.teams[1].remainingPurse).toBe('100000000.00');
        expect(f.retained[0].playerId).toBe(RETAINED);
        expect(f.players.map(p => p.playerId).sort())
          .toEqual([OFFICIAL1, OFFICIAL2].sort());

        expect(f.auction.status).toBe('DRAFT');
        expect(f.auction.queueFinalizedAt).toBeNull();

        if (queueMode === 'SET_WISE') {
          expect(f.players.map(p => p.officialSerial))
            .toEqual([1, 2]);
        }
      });
    },
  );

  it('rejects unauthorized initialization before writes', async () => {
    const f = fixture();

    auth.mockRejectedValueOnce(new Error('denied'));

    await expect(f.execute()).rejects.toThrow('denied');
    expect(f.events).toEqual([]);
  });

  it('rejects mismatched host identity', async () => {
    const f = fixture();
    f.auction.hostUserId = 'other';

    await expect(f.execute()).rejects.toThrow(/invalid/);
    expect(f.events).toEqual([]);
  });

  it('rejects an already locked draft', async () => {
    const f = fixture();
    f.auction.configurationLockedAt = new Date();

    await expect(f.execute()).rejects.toThrow(/initialized/);
    expect(f.events).toEqual([]);
  });

  it('rejects existing initialization inventory', async () => {
    const f = fixture();
    f.tx.auctionTeam.count.mockResolvedValueOnce(1);

    await expect(f.execute()).rejects.toThrow(/inventory/);
    expect(f.events).toEqual([]);
  });

  it('rejects an unavailable verified snapshot', async () => {
    const f = fixture();

    snapshots.mockRejectedValueOnce(new Error('not ready'));

    await expect(f.execute()).rejects.toThrow('not ready');
    expect(f.events).toEqual([]);
  });

  it('rejects expired transactional authority', async () => {
    const f = fixture();

    f.actor.sessionExpiresAt = Date.now() - 1;

    await expect(f.execute()).rejects.toThrow(/expired/);
    expect(f.events).toEqual([]);
  });

  it('rejects incomplete retained roster persistence', async () => {
    const f = fixture();

    f.tx.auctionRetainedPlayer.createMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(f.execute()).rejects.toThrow(/incomplete official retained/);

    expect(f.tx.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(f.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('rejects a failed purse finalization', async () => {
    const f = fixture();

    f.tx.auctionTeam.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(f.execute()).rejects.toThrow(/purse finalization/);
    expect(f.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('rejects incomplete queue persistence', async () => {
    const f = fixture();

    f.tx.auctionPlayer.createMany.mockResolvedValueOnce({ count: 0 });

    await expect(f.execute()).rejects.toThrow(/incomplete official auction/);
  });

  it('rejects missing trigger-generated allocations', async () => {
    const f = fixture();

    f.tx.auctionPlayerAllocation.findMany.mockResolvedValueOnce([]);

    await expect(f.execute()).rejects.toThrow(/missing player allocations/);
  });

  it('rejects a bound dataset mismatch', async () => {
    const f = fixture();
    f.bound.dataset.id = 'other';

    await expect(f.execute()).rejects.toThrow(/bound snapshot/);
    expect(f.events).toEqual([]);
  });

  it('rejects manual official pool exclusions before writing', async () => {
    const f = fixture();
    f.auction.excludedPlayerIds = [OFFICIAL1];

    await expect(f.execute()).rejects.toThrow(/exclusions/);
    expect(f.events).toEqual([]);
  });
});

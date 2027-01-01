import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

vi.mock('./fresh-squad-snapshot-resolver.js', () => ({
  createPrismaSnapshotSelection: vi.fn(async () => ({})),
}));

vi.mock('./auction-snapshot-digest.js', async importOriginal => {
  const actual =
    await importOriginal<typeof import('./auction-snapshot-digest.js')>();

  return {
    ...actual,
    calculateRulebookDigest: vi.fn(() => 'a'.repeat(64)),
    calculateDatasetDigest: vi.fn(() => 'b'.repeat(64)),
  };
});

vi.mock('./auction-snapshot-publication-prisma.js', () => ({
  exactSnapshotDecimal: (value: unknown) => value,
}));

import {
  loadBoundFreshSquadSnapshots,
  loadBoundOfficialRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  buildOfficialRetentionInitializationPlan,
} from './official-retention-initialization-plan.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const RULEBOOK = '10000000-0000-4000-8000-000000000002';
const DATASET = '10000000-0000-4000-8000-000000000003';

function fixture(format = 'OFFICIAL_RETENTION') {
  const auction = {
    id: AUCTION,
    format,
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    leagueId: 'IPL',
    season: '2026',
    rulebookId: RULEBOOK as string | null,
    datasetId: DATASET as string | null,
    leagueRulesId: null as string | null,
  };

  const rulebook = {
    id: RULEBOOK,
    leagueId: 'IPL',
    season: '2026',
    version: 1,
    format,
    verifiedAt: new Date('2026-01-01') as Date | null,
    contentDigest: 'a'.repeat(64) as string | null,
    teamPurse: '100.00',
    maximumSquadSize: 25,
  };

  const dataset = {
    id: DATASET,
    leagueId: 'IPL',
    season: '2026',
    version: 1,
    verifiedAt: new Date('2026-01-01') as Date | null,
    contentDigest: 'b'.repeat(64) as string | null,
    freshSquadReady: format === 'FRESH_SQUAD',
    officialRetentionReady: format === 'OFFICIAL_RETENTION',
    customRetentionReady: false,
  };

  const teams = [
    {
      datasetId: DATASET,
      teamCode: 'A',
      teamName: 'Team A',
      officialTotalSpent: '20.00',
      officialRemainingPurse: '80.00',
      officialRetainedCount: 1,
      officialOverseasCount: 0,
    },
    {
      datasetId: DATASET,
      teamCode: 'B',
      teamName: 'Team B',
      officialTotalSpent: '0.00',
      officialRemainingPurse: '100.00',
      officialRetainedCount: 0,
      officialOverseasCount: 0,
    },
  ];

  const players = [
    {
      datasetId: DATASET,
      playerId: 'retained-a',
      officialRetainedTeamCode: 'A' as string | null,
      officialSalary: '15.00' as string | null,
      officialRetentionDeduction: '20.00' as string | null,
      isOverseas: false,
      isOfficialAuctionListed: false,
      basePrice: null as string | null,
    },
    {
      datasetId: DATASET,
      playerId: 'auction-listed',
      officialRetainedTeamCode: null,
      officialSalary: null,
      officialRetentionDeduction: null,
      isOverseas: false,
      isOfficialAuctionListed: true,
      basePrice: '2.00',
    },
  ];

  const client = {
    auction: {
      findUnique: vi.fn(async () => auction),
    },
    auctionRulebook: {
      findUnique: vi.fn(async () => rulebook),
    },
    auctionDataset: {
      findUnique: vi.fn(async () => dataset),
    },
    auctionDatasetTeam: {
      findMany: vi.fn(async () => teams),
    },
    auctionDatasetPlayer: {
      findMany: vi.fn(async () => players),
    },
  };

  return {
    auction, rulebook, dataset, teams, players, client,
    tx: client as unknown as Prisma.TransactionClient,
  };
}

describe('Official Retention bound snapshot integration', () => {
  it('loads the bound official snapshot and calculates retained squads', async () => {
    const f = fixture();

    const bound =
      await loadBoundOfficialRetentionSnapshots(f.tx, AUCTION);

    if (typeof bound.rulebook.maximumSquadSize !== 'number') {
      throw new Error('Missing maximum squad size');
    }

    const datasetPlayers = bound.players.map(row => {
      if (
        typeof row.isOverseas !== 'boolean' ||
        typeof row.isOfficialAuctionListed !== 'boolean'
      ) {
        throw new Error('Invalid player classification');
      }

      return {
        ...row,
        isOverseas: row.isOverseas,
        isOfficialAuctionListed: row.isOfficialAuctionListed,
      };
    });

    const plan = buildOfficialRetentionInitializationPlan({
      datasetId: bound.dataset.id,
      teamPurse: bound.rulebook.teamPurse,
      maximumSquadSize: bound.rulebook.maximumSquadSize,
      selectedTeamCodes: ['A', 'B'],
      datasetTeams: bound.teams,
      datasetPlayers,
    });

    expect(plan.teams[0].remainingPurse).toBe('80.00');
    expect(plan.retainedPlayers).toHaveLength(1);
    expect(plan.auctionPlayerIds).toEqual(['auction-listed']);

    expect(f.client.auctionDataset.findUnique)
      .toHaveBeenCalledWith({ where: { id: DATASET } });

    expect(f.client.auctionDatasetPlayer.findMany)
      .toHaveBeenCalledWith({ where: { datasetId: DATASET } });
  });

  it('preserves the existing Fresh Squad loader', async () => {
    const f = fixture('FRESH_SQUAD');

    await expect(loadBoundFreshSquadSnapshots(f.tx, AUCTION))
      .resolves.toMatchObject({
        auction: { format: 'FRESH_SQUAD' },
      });
  });

  it('does not permit official retention through Fresh Squad', async () => {
    const f = fixture();

    await expect(loadBoundFreshSquadSnapshots(f.tx, AUCTION))
      .rejects.toThrow();
  });

  it('does not permit Fresh Squad through Official Retention', async () => {
    const f = fixture('FRESH_SQUAD');

    await expect(loadBoundOfficialRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow();
  });

  const invalidCases: Array<
    [string, (f: ReturnType<typeof fixture>) => void]
  > = [
    ['missing official readiness', f => {
      f.dataset.officialRetentionReady = false;
    }],
    ['Fresh Squad readiness substitution', f => {
      f.dataset.officialRetentionReady = false;
      f.dataset.freshSquadReady = true;
    }],
    ['Custom Retention readiness substitution', f => {
      f.dataset.officialRetentionReady = false;
      f.dataset.customRetentionReady = true;
    }],
    ['incorrect rulebook format', f => {
      f.rulebook.format = 'FRESH_SQUAD';
    }],
    ['cross-season dataset', f => {
      f.dataset.season = '2025';
    }],
    ['unverified rulebook', f => {
      f.rulebook.verifiedAt = null;
    }],
    ['unverified dataset', f => {
      f.dataset.verifiedAt = null;
    }],
    ['rulebook digest mismatch', f => {
      f.rulebook.contentDigest = 'c'.repeat(64);
    }],
    ['dataset digest mismatch', f => {
      f.dataset.contentDigest = 'c'.repeat(64);
    }],
    ['missing permanent binding', f => {
      f.auction.datasetId = null;
    }],
    ['cross-dataset player', f => {
      f.players[0].datasetId = 'other';
    }],
    ['duplicate player', f => {
      f.players.push(f.players[0]);
    }],
    ['missing team inventory', f => {
      f.teams.length = 0;
    }],
    ['active auction', f => {
      f.auction.status = 'ACTIVE';
    }],
    ['incorrect auction mode', f => {
      f.auction.mode = 'FULLY_CUSTOMISED';
    }],
    ['legacy rule binding', f => {
      f.auction.leagueRulesId = RULEBOOK;
    }],
  ];

  for (const [label, mutate] of invalidCases) {
    it(`rejects ${label}`, async () => {
      const f = fixture();
      mutate(f);

      await expect(
        loadBoundOfficialRetentionSnapshots(f.tx, AUCTION),
      ).rejects.toThrow();
    });
  }
});

import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  calculateDatasetDigest,
  calculateRulebookDigest,
} from './auction-snapshot-digest.js';

import {
  loadBoundCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  createPrismaSnapshotSelection,
} from './fresh-squad-snapshot-resolver.js';

import {
  resolveExistingLeagueCustomRetentionAuctionPrice,
} from './existing-league-custom-retention-inventory.js';

vi.mock('./fresh-squad-snapshot-resolver.js', () => ({
  createPrismaSnapshotSelection: vi.fn(async () => undefined),
}));

const AUCTION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DATASET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RULEBOOK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PLAYER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function fixture() {
  const verifiedAt = new Date('2026-12-01T00:00:00Z');

  const rulebookContent = {
    id: RULEBOOK,
    leagueId: 'SYNTHETIC',
    season: '2026',
    format: 'CUSTOM_RETENTION',
    version: 1,
    currency: 'INR',
    teamPurse: '1250000000.00',
    minimumSquadSize: 18,
    maximumSquadSize: 25,
    maximumOverseasPlayers: 8,
    maximumOverseasInXI: 4,
    minimumLocalPlayers: null,
    minimumUnder22Players: null,
    bidIncrements: {
      mode: 'FIXED_EXACT',
      source: 'SYNTHETIC',
      tiers: [],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 500000,
      },
    },
    retentionPolicy: { maximumSlots: 6 },
    rtmPolicy: null,
    eligibilityPolicy: { reference: 'SYNTHETIC' },
    sourceEvidence: { reference: 'synthetic-rulebook' },
  };

  const rulebook = {
    ...rulebookContent,
    teamPurse: new Prisma.Decimal(rulebookContent.teamPurse),
    verifiedAt: verifiedAt as Date | null,
    contentDigest: calculateRulebookDigest(rulebookContent),
  };

  const datasetContent = {
    id: DATASET,
    leagueId: 'SYNTHETIC',
    season: '2026',
    version: 1,
    contentRevision: 1n,
    sourceEvidence: { reference: 'synthetic-dataset' },
    freshSquadReady: false,
    officialRetentionReady: false,
    customRetentionReady: true,
  };

  const teams = ['A', 'B'].map(code => ({
    datasetId: DATASET,
    teamCode: code,
    teamName: `Team ${code}`,
    officialTotalSpent: null,
    officialRemainingPurse: null,
    officialRetainedCount: null,
    officialOverseasCount: null,
    sourceEvidence: { reference: 'synthetic-team' },
  }));

  const players = [{
    datasetId: DATASET,
    playerId: PLAYER,
    playerName: 'Synthetic Player',
    nationality: 'India',
    role: 'BATTER',
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'A',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: false,
    isEligibleReleasedPlayer: true,
    basePrice: null,
    priceSource: null,
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { reference: 'synthetic-player' },
  }];

  const dataset = {
    ...datasetContent,
    verifiedAt: verifiedAt as Date | null,
    contentDigest: calculateDatasetDigest(
      datasetContent, teams, players,
    ),
  };

  const auction = {
    id: AUCTION,
    format: 'CUSTOM_RETENTION',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    leagueId: 'SYNTHETIC',
    season: '2026',
    rulebookId: RULEBOOK as string | null,
    datasetId: DATASET as string | null,
    leagueRulesId: null,
  };

  const mock = {
    auction: { findUnique: vi.fn(async () => auction) },
    auctionRulebook: { findUnique: vi.fn(async () => rulebook) },
    auctionDataset: { findUnique: vi.fn(async () => dataset) },
    auctionDatasetTeam: { findMany: vi.fn(async () => teams) },
    auctionDatasetPlayer: { findMany: vi.fn(async () => players) },
  };

  return {
    auction,
    rulebook,
    dataset,
    teams,
    players,
    mock,
    tx: mock as unknown as Prisma.TransactionClient,
  };
}

describe('Existing League Custom Retention snapshot binding', () => {
  it('loads permanently bound, digest-verified previous squads', async () => {
    const f = fixture();

    const result = await loadBoundCustomRetentionSnapshots(f.tx, AUCTION);

    expect(result.auction.format).toBe('CUSTOM_RETENTION');
    expect(result.inventory.previousSquads[0].players).toHaveLength(1);

    expect(resolveExistingLeagueCustomRetentionAuctionPrice(
      result.inventory.auctionCandidates[0],
    ).basePrice).toBe('20000000.00');

    expect(f.mock.auctionRulebook.findUnique)
      .toHaveBeenCalledWith({ where: { id: RULEBOOK } });

    expect(f.mock.auctionDataset.findUnique)
      .toHaveBeenCalledWith({ where: { id: DATASET } });

    expect(f.mock.auctionDatasetPlayer.findMany)
      .toHaveBeenCalledWith({ where: { datasetId: DATASET } });
  });

  it('rejects other format readiness without Custom Retention readiness', async () => {
    const f = fixture();

    f.dataset.customRetentionReady = false;
    f.dataset.freshSquadReady = true;
    f.dataset.officialRetentionReady = true;

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/metadata/);

    expect(f.mock.auctionDatasetPlayer.findMany).not.toHaveBeenCalled();
  });

  it('rejects an incorrect rulebook format', async () => {
    const f = fixture();

    f.rulebook.format = 'OFFICIAL_RETENTION';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/metadata/);
  });

  it('rejects an incorrect dataset scope', async () => {
    const f = fixture();

    f.dataset.season = '2025';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/metadata/);
  });

  it('rejects an unverified dataset', async () => {
    const f = fixture();

    f.dataset.verifiedAt = null;

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/metadata/);
  });

  it('rejects an unverified rulebook', async () => {
    const f = fixture();

    f.rulebook.verifiedAt = null;

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/metadata/);
  });

  it('rejects a modified rulebook even with a valid-looking digest', async () => {
    const f = fixture();

    f.rulebook.teamPurse = new Prisma.Decimal('50000000.00');

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/rulebook digest mismatch/);
  });

  it('rejects modified previous squad ownership', async () => {
    const f = fixture();

    f.players[0].historicalTeamCode = 'B';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/dataset digest mismatch/);
  });

  it('rejects cross-dataset player rows', async () => {
    const f = fixture();

    f.players[0].datasetId = RULEBOOK;

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/Cross-dataset/);
  });

  it('rejects duplicate dataset player identities', async () => {
    const f = fixture();

    f.players.push({ ...f.players[0] });

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/Duplicate bound inventory/);
  });

  it('rejects a missing permanent dataset binding', async () => {
    const f = fixture();

    f.auction.datasetId = null;

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow(/binding/);
  });

  it('rejects an incorrect auction format', async () => {
    const f = fixture();

    f.auction.format = 'FRESH_SQUAD';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow();
  });

  it('rejects Fully Customised mode from official snapshot loading', async () => {
    const f = fixture();

    f.auction.mode = 'CUSTOM';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow();
  });

  it.each(['ACTIVE', 'PAUSED', 'COMPLETED'])(
    'rejects auction status %s',
    async status => {
      const f = fixture();

      f.auction.status = status;

      await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
        .rejects.toThrow();
    },
  );

  it('rejects a draft outside IDLE phase', async () => {
    const f = fixture();

    f.auction.phase = 'BIDDING';

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow();
  });

  it('requires the existing transaction consistency guard', async () => {
    const f = fixture();

    vi.mocked(createPrismaSnapshotSelection)
      .mockRejectedValueOnce(new Error('Unsafe transaction'));

    await expect(loadBoundCustomRetentionSnapshots(f.tx, AUCTION))
      .rejects.toThrow('Unsafe transaction');

    expect(f.mock.auction.findUnique).not.toHaveBeenCalled();
  });
});

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  calculateRulebookDigest,
  calculateDatasetDigest,
} from './auction-snapshot-digest.js';

import {
  resolveFreshSquadSnapshotPair,
  createPrismaSnapshotSelection,
  type SnapshotSelectionTransaction,
} from './fresh-squad-snapshot-resolver.js';

const scope = {
  leagueId: 'IPL',
  season: '2026',
};

function fixture() {
  const rulebook = {
    id: 'rulebook-1',
    ...scope,
    version: 1,
    format: 'FRESH_SQUAD',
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
      tiers: [
        { below: 10000000, increment: 500000 },
      ],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 1000000,
      },
    },
    retentionPolicy: null,
    rtmPolicy: null,
    eligibilityPolicy: { mode: 'FRESH_SQUAD' },
    sourceEvidence: { reference: 'synthetic-rulebook' },
    verifiedAt: new Date('2026-01-02T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    contentDigest: '',
  };

  rulebook.contentDigest = calculateRulebookDigest(
    rulebook,
  );

  const dataset = {
    id: 'dataset-1',
    ...scope,
    version: 1,
    contentRevision: 2n,
    freshSquadReady: true,
    officialRetentionReady: false,
    customRetentionReady: false,
    sourceEvidence: { reference: 'synthetic-dataset' },
    verifiedAt: new Date('2026-01-02T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    contentDigest: '',
  };

  const teams = [{
    datasetId: dataset.id,
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    officialTotalSpent: null,
    officialRemainingPurse: null,
    officialRetainedCount: null,
    officialOverseasCount: null,
    sourceEvidence: { reference: 'synthetic-team' },
  }];

  const players = [{
    datasetId: dataset.id,
    playerId: 'player-1',
    playerName: 'Synthetic Player',
    nationality: 'India',
    role: 'BATTER',
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'MI',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '5000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'TEST',
    officialSalary: null,
    officialRetentionDeduction: null,
    sourceEvidence: { reference: 'synthetic-player' },
  }];

  dataset.contentDigest = calculateDatasetDigest(
    dataset,
    teams,
    players,
  );

  const tx = {
    latestPublishedRulebook: vi.fn<
      SnapshotSelectionTransaction['latestPublishedRulebook']
    >(async () => rulebook),

    latestPublishedDataset: vi.fn<
      SnapshotSelectionTransaction['latestPublishedDataset']
    >(async () => dataset),

    readDatasetTeams: vi.fn<
      SnapshotSelectionTransaction['readDatasetTeams']
    >(async () => teams),

    readDatasetPlayers: vi.fn<
      SnapshotSelectionTransaction['readDatasetPlayers']
    >(async () => players),
  };

  return { rulebook, dataset, teams, players, tx };
}

describe('verified Fresh Squad snapshot selection', () => {
  it('returns exact verified immutable snapshot identities', async () => {
    const f = fixture();

    const result = await resolveFreshSquadSnapshotPair(
      f.tx,
      scope,
    );

    expect(result).toEqual({
      ...scope,
      format: 'FRESH_SQUAD',
      rulebookId: f.rulebook.id,
      datasetId: f.dataset.id,
      rulebookVersion: 1,
      datasetVersion: 1,
      rulebookDigest: f.rulebook.contentDigest,
      datasetDigest: f.dataset.contentDigest,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects invalid scope before querying', async () => {
    const f = fixture();

    await expect(resolveFreshSquadSnapshotPair(f.tx, {
      leagueId: ' IPL ',
      season: '2026',
    })).rejects.toThrow(/scope/i);

    expect(f.tx.latestPublishedRulebook)
      .not.toHaveBeenCalled();
  });

  it('rejects missing published rulebook', async () => {
    const f = fixture();

    f.tx.latestPublishedRulebook.mockResolvedValue(null);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/rulebook/i);
  });

  it('rejects missing published dataset', async () => {
    const f = fixture();

    f.tx.latestPublishedDataset.mockResolvedValue(null);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/dataset/i);
  });

  it('does not fall back when latest dataset is unready', async () => {
    const f = fixture();

    f.tx.latestPublishedDataset.mockResolvedValueOnce({
      ...f.dataset,
      version: 2,
      freshSquadReady: false,
    });

    f.tx.latestPublishedDataset.mockResolvedValue(f.dataset);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/readiness/i);

    expect(f.tx.latestPublishedDataset)
      .toHaveBeenCalledTimes(1);

    expect(f.tx.readDatasetPlayers)
      .not.toHaveBeenCalled();
  });

  it('rejects cross-season rulebook', async () => {
    const f = fixture();

    f.tx.latestPublishedRulebook.mockResolvedValue({
      ...f.rulebook,
      season: '2025',
    });

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/metadata/i);
  });

  it('rejects modified rulebook with stale digest', async () => {
    const f = fixture();

    f.tx.latestPublishedRulebook.mockResolvedValue({
      ...f.rulebook,
      teamPurse: '1.00',
    });

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/rulebook digest/i);
  });

  it('rejects modified dataset player with stale digest', async () => {
    const f = fixture();

    f.tx.readDatasetPlayers.mockResolvedValue([
      { ...f.players[0], basePrice: '6000000.00' },
    ]);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/dataset digest/i);
  });

  it('rejects cross-dataset child references', async () => {
    const f = fixture();

    f.tx.readDatasetPlayers.mockResolvedValue([
      { ...f.players[0], datasetId: 'other-dataset' },
    ]);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/cross-dataset/i);
  });

  it('rejects duplicate player identity', async () => {
    const f = fixture();

    f.tx.readDatasetPlayers.mockResolvedValue([
      ...f.players,
      ...f.players,
    ]);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/duplicate/i);
  });

  it('rejects empty published team inventory', async () => {
    const f = fixture();

    f.tx.readDatasetTeams.mockResolvedValue([]);

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/inventory/i);
  });

  it('rejects noncanonical uppercase digest', async () => {
    const f = fixture();

    f.tx.latestPublishedDataset.mockResolvedValue({
      ...f.dataset,
      contentDigest: f.dataset.contentDigest.toUpperCase(),
    });

    await expect(resolveFreshSquadSnapshotPair(f.tx, scope))
      .rejects.toThrow(/digest/i);
  });
});

function decimal(value: string) {
  return {
    toFixed: () => value,
    equals: (other: string) => other === value,
  };
}

function prismaFixture(isolation = 'repeatable read') {
  const f = fixture();

  const client = {
    $queryRaw: vi.fn(async () => [{ isolation }]),

    auctionRulebook: {
      findFirst: vi.fn(async () => ({
        ...f.rulebook,
        teamPurse: decimal(f.rulebook.teamPurse),
      })),
    },

    auctionDataset: {
      findFirst: vi.fn(async () => f.dataset),
    },

    auctionDatasetTeam: {
      findMany: vi.fn(async () => f.teams),
    },

    auctionDatasetPlayer: {
      findMany: vi.fn(async () => [{
        ...f.players[0],
        basePrice: decimal(f.players[0].basePrice),
      }]),
    },
  };

  return {
    ...f,
    client,
    tx: client as unknown as Prisma.TransactionClient,
  };
}

describe('Prisma snapshot selection adapter', () => {
  it('rejects insufficient transaction isolation', async () => {
    const f = prismaFixture('read committed');

    await expect(createPrismaSnapshotSelection(f.tx))
      .rejects.toThrow(/isolation/i);
  });

  it('selects latest publication without readiness filtering', async () => {
    const f = prismaFixture();

    const selection = await createPrismaSnapshotSelection(
      f.tx,
    );

    await selection.latestPublishedRulebook(scope);
    await selection.latestPublishedDataset(scope);

    expect(f.client.auctionRulebook.findFirst)
      .toHaveBeenCalledWith({
        where: {
          ...scope,
          format: 'FRESH_SQUAD',
          verifiedAt: { not: null },
        },
        orderBy: { version: 'desc' },
      });

    expect(f.client.auctionDataset.findFirst)
      .toHaveBeenCalledWith({
        where: {
          ...scope,
          verifiedAt: { not: null },
        },
        orderBy: { version: 'desc' },
      });
  });

  it('normalizes exact decimals before digest verification', async () => {
    const f = prismaFixture();

    const selection = await createPrismaSnapshotSelection(
      f.tx,
    );

    const result = await resolveFreshSquadSnapshotPair(
      selection,
      scope,
    );

    expect(result.rulebookDigest).toBe(
      f.rulebook.contentDigest,
    );

    expect(result.datasetDigest).toBe(
      f.dataset.contentDigest,
    );

    expect(f.client.auctionDatasetTeam.findMany)
      .toHaveBeenCalledWith({
        where: { datasetId: f.dataset.id },
      });

    expect(f.client.auctionDatasetPlayer.findMany)
      .toHaveBeenCalledWith({
        where: { datasetId: f.dataset.id },
      });
  });

  it('accepts serializable caller-owned transaction', async () => {
    const f = prismaFixture('serializable');

    const selection = await createPrismaSnapshotSelection(
      f.tx,
    );

    const result = await resolveFreshSquadSnapshotPair(
      selection,
      scope,
    );

    expect(result.datasetId).toBe(f.dataset.id);
    expect(f.client.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  hasFreshSquadSnapshotMetadata,
  type FreshSquadScope,
  type FreshSquadRulebookMetadata,
  type FreshSquadDatasetMetadata,
} from './fresh-squad-snapshot.policy.js';

import {
  calculateRulebookDigest,
  calculateDatasetDigest,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

type Row = Readonly<Record<string, unknown>>;

type RulebookRow =
  Row & FreshSquadRulebookMetadata;

type DatasetRow =
  Row & FreshSquadDatasetMetadata;

/**
 * All reads must share the caller's consistent
 * database transaction.
 *
 * Latest means highest published version, not the
 * highest version that happens to pass validation.
 */
export interface SnapshotSelectionTransaction {
  latestPublishedRulebook(
    scope: FreshSquadScope,
  ): Promise<RulebookRow | null>;

  latestPublishedDataset(
    scope: FreshSquadScope,
  ): Promise<DatasetRow | null>;

  readDatasetTeams(
    datasetId: string,
  ): Promise<readonly Row[]>;

  readDatasetPlayers(
    datasetId: string,
  ): Promise<readonly Row[]>;
}

export interface VerifiedFreshSquadSnapshotPair {
  readonly leagueId: string;
  readonly season: string;
  readonly format: 'FRESH_SQUAD';
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly rulebookVersion: number;
  readonly datasetVersion: number;
  readonly rulebookDigest: string;
  readonly datasetDigest: string;
}

function fail(message: string): never {
  throw new Error(
    `Fresh Squad snapshot selection failed: ${message}`,
  );
}

function canonicalText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function assertChildInventory(
  rows: readonly Row[],
  datasetId: string,
  identityField: 'teamCode' | 'playerId',
): void {
  if (rows.length === 0) {
    fail(`Missing ${identityField} inventory.`);
  }

  const seen = new Set<string>();

  for (const row of rows) {
    if (row.datasetId !== datasetId) {
      fail('Cross-dataset child reference.');
    }

    const identity = row[identityField];

    if (!canonicalText(identity)) {
      fail(`Invalid ${identityField}.`);
    }

    if (seen.has(identity)) {
      fail(`Duplicate ${identityField}.`);
    }

    seen.add(identity);
  }
}

/**
 * Resolve a published rulebook and dataset by scope.
 *
 * The caller does not supply snapshot IDs or versions.
 * A missing, invalid or unready latest publication is
 * rejected without attempting an older version.
 *
 * This method returns validated snapshot identities.
 * Permanent auction binding must occur within the same
 * caller-owned transaction in the subsequent service.
 */
export async function resolveFreshSquadSnapshotPair(
  tx: SnapshotSelectionTransaction,
  requestedScope: FreshSquadScope,
): Promise<VerifiedFreshSquadSnapshotPair> {
  const scope: FreshSquadScope = {
    leagueId: requestedScope.leagueId,
    season: requestedScope.season,
  };

  if (
    !canonicalText(scope.leagueId) ||
    !canonicalText(scope.season)
  ) {
    fail('Invalid league-season scope.');
  }

  const rulebook = await tx.latestPublishedRulebook(scope);

  if (!rulebook) {
    fail('No published rulebook.');
  }

  const dataset = await tx.latestPublishedDataset(scope);

  if (!dataset) {
    fail('No published dataset.');
  }

  if (
    !hasFreshSquadSnapshotMetadata(
      scope,
      rulebook,
      dataset,
    )
  ) {
    fail('Latest snapshot metadata or readiness is invalid.');
  }

  if (
    typeof rulebook.contentDigest !== 'string' ||
    typeof dataset.contentDigest !== 'string'
  ) {
    fail('Missing published digest.');
  }

  const rulebookDigest = calculateRulebookDigest(
    rulebook,
  );

  if (
    !matchesSnapshotDigest(
      rulebook.contentDigest,
      rulebookDigest,
    )
  ) {
    fail('Published rulebook digest mismatch.');
  }

  const datasetId = dataset.id;

  const teams = await tx.readDatasetTeams(datasetId);
  const players = await tx.readDatasetPlayers(datasetId);

  assertChildInventory(teams, datasetId, 'teamCode');
  assertChildInventory(players, datasetId, 'playerId');

  const datasetDigest = calculateDatasetDigest(
    dataset,
    teams,
    players,
  );

  if (
    !matchesSnapshotDigest(
      dataset.contentDigest,
      datasetDigest,
    )
  ) {
    fail('Published dataset digest mismatch.');
  }

  return Object.freeze({
    leagueId: scope.leagueId,
    season: scope.season,
    format: 'FRESH_SQUAD',
    rulebookId: rulebook.id,
    datasetId,
    rulebookVersion: rulebook.version,
    datasetVersion: dataset.version,
    rulebookDigest,
    datasetDigest,
  });
}

/**
 * Adapt an existing Prisma transaction.
 *
 * Deliberately does not create a client or start a
 * separate transaction.
 *
 * Selection requires Repeatable Read or Serializable.
 */
export async function createPrismaSnapshotSelection(
  tx: Prisma.TransactionClient,
): Promise<SnapshotSelectionTransaction> {
  const isolation = await tx.$queryRaw<Array<{
    isolation: string;
  }>>`
    SELECT
      current_setting('transaction_isolation') AS isolation
  `;

  if (
    isolation.length !== 1 ||
    !['repeatable read', 'serializable'].includes(
      isolation[0].isolation,
    )
  ) {
    fail('Consistent transaction isolation is required.');
  }

  return {
    async latestPublishedRulebook(scope) {
      const row = await tx.auctionRulebook.findFirst({
        where: {
          leagueId: scope.leagueId,
          season: scope.season,
          format: 'FRESH_SQUAD',
          verifiedAt: { not: null },
        },
        orderBy: { version: 'desc' },
      });

      if (!row) {
        return null;
      }

      return {
        ...row,
        teamPurse: exactSnapshotDecimal(
          row.teamPurse,
        ),
      };
    },

    async latestPublishedDataset(scope) {
      // Do not filter freshSquadReady or contentDigest
      // here. The latest publication must be selected
      // before validating readiness and digest.
      return tx.auctionDataset.findFirst({
        where: {
          leagueId: scope.leagueId,
          season: scope.season,
          verifiedAt: { not: null },
        },
        orderBy: { version: 'desc' },
      });
    },

    async readDatasetTeams(datasetId) {
      const rows = await tx.auctionDatasetTeam.findMany({
        where: { datasetId },
      });

      return rows.map(row => ({
        ...row,
        officialTotalSpent: exactSnapshotDecimal(
          row.officialTotalSpent,
        ),
        officialRemainingPurse: exactSnapshotDecimal(
          row.officialRemainingPurse,
        ),
      }));
    },

    async readDatasetPlayers(datasetId) {
      const rows = await tx.auctionDatasetPlayer.findMany({
        where: { datasetId },
      });

      return rows.map(row => ({
        ...row,
        basePrice: exactSnapshotDecimal(
          row.basePrice,
        ),
        officialSalary: exactSnapshotDecimal(
          row.officialSalary,
        ),
        officialRetentionDeduction: exactSnapshotDecimal(
          row.officialRetentionDeduction,
        ),
      }));
    },
  };
}

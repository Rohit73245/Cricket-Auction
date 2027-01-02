import type { Prisma } from '../../generated/prisma/client.js';

import {
  hasFreshSquadSnapshotMetadata,
  hasOfficialRetentionSnapshotMetadata,
  hasCustomRetentionSnapshotMetadata,
} from './fresh-squad-snapshot.policy.js';

import {
  calculateRulebookDigest,
  calculateDatasetDigest,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  createPrismaSnapshotSelection,
} from './fresh-squad-snapshot-resolver.js';

import {
  buildExistingLeagueCustomRetentionInventory,
} from './existing-league-custom-retention-inventory.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function assertInventory<T extends {
  datasetId: string;
}>(
  rows: readonly T[],
  datasetId: string,
  identity: (row: T) => string,
) {
  if (rows.length === 0) {
    throw new Error('Missing bound dataset inventory');
  }

  const seen = new Set<string>();

  for (const row of rows) {
    if (row.datasetId !== datasetId) {
      throw new Error('Cross-dataset inventory reference');
    }

    const id = identity(row);

    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      id !== id.trim()
    ) {
      throw new Error('Invalid bound inventory identity');
    }

    if (seen.has(id)) {
      throw new Error('Duplicate bound inventory identity');
    }

    seen.add(id);
  }
}

/**
 * Read-only internal initialization loader.
 *
 * It deliberately does not select the latest published versions.
 * Only permanently bound rulebook and dataset IDs are accepted.
 *
 * The initialization transaction must acquire the auction parent
 * lock before invoking this loader. Application authorization
 * remains the responsibility of the caller.
 */
export async function loadBoundFreshSquadSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return loadVerifiedBoundSnapshots(
    tx, auctionId, 'DRAFT', 'FRESH_SQUAD',
  );
}

/**
 * Internal live-state loader.
 * Caller must hold the auction parent lock and enforce
 * application authorization before invoking this function.
 */
export async function loadBoundLiveFreshSquadSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return loadVerifiedBoundSnapshots(
    tx, auctionId, 'LIVE', 'FRESH_SQUAD',
  );
}

/**
 * Internal final-review snapshot loader.
 *
 * Caller must hold the auction parent lock and enforce
 * closure authorization within the same transaction.
 *
 * This loader verifies only permanently bound snapshots.
 * It does not authorize closure or permit completed auctions.
 */
export async function loadBoundFinalReviewFreshSquadSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return loadVerifiedBoundSnapshots(
    tx, auctionId, 'FINAL_REVIEW', 'FRESH_SQUAD',
  );
}

/**
 * Internal paused-state recovery loader.
 * Requires the caller's existing WATCH authorization
 * and auction parent lock. Does not authorize mutations.
 */
export async function loadBoundPausedFreshSquadSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return loadVerifiedBoundSnapshots(
    tx, auctionId, 'PAUSED_RECOVERY', 'FRESH_SQUAD',
  );
}

async function loadVerifiedBoundSnapshots<
  Format extends 'FRESH_SQUAD' | 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
>(
  tx: Prisma.TransactionClient,
  auctionId: string,
  context: 'DRAFT' | 'LIVE' | 'FINAL_REVIEW' | 'PAUSED_RECOVERY',
  expectedFormat: Format,
) {
  if (
    expectedFormat !== 'FRESH_SQUAD' &&
    context !== 'DRAFT' &&
    !(expectedFormat === 'CUSTOM_RETENTION' && context === 'LIVE')
  ) {
    throw new Error('Unsupported bound snapshot context');
  }

  if (!isUuid(auctionId)) {
    throw new Error('Invalid auction identity');
  }

  // Reuse the established consistent-transaction safety check.
  // Do not invoke its latest-version selection methods.
  await createPrismaSnapshotSelection(tx);

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      format: true,
      mode: true,
      status: true,
      phase: true,
      leagueId: true,
      season: true,
      rulebookId: true,
      datasetId: true,
      leagueRulesId: true,
    },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.format !== expectedFormat ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    (context === 'DRAFT'
      ? auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE'
      : context === 'FINAL_REVIEW'
        ? auction.status !== 'ACTIVE' ||
          auction.phase !== 'FINAL_REVIEW'
        : context === 'PAUSED_RECOVERY'
          ? auction.status !== 'PAUSED' ||
            auction.phase !== 'BIDDING'
          : auction.status !== 'ACTIVE' ||
            (
              auction.phase !== 'BIDDING' &&
              auction.phase !== 'SET_PREPARATION'
            )) ||
    auction.leagueRulesId !== null
  ) {
    throw new Error(
      context === 'DRAFT'
        ? 'Invalid Fresh Squad initialization draft'
        : context === 'FINAL_REVIEW'
          ? 'Invalid Fresh Squad final review state'
          : 'Invalid Fresh Squad live auction state',
    );
  }

  if (
    !auction.leagueId ||
    !auction.season ||
    !isUuid(auction.rulebookId) ||
    !isUuid(auction.datasetId)
  ) {
    throw new Error('Missing permanent snapshot binding');
  }

  const rulebookRow = await tx.auctionRulebook.findUnique({
    where: { id: auction.rulebookId },
  });

  const dataset = await tx.auctionDataset.findUnique({
    where: { id: auction.datasetId },
  });

  if (
    !rulebookRow ||
    !dataset ||
    rulebookRow.id !== auction.rulebookId ||
    dataset.id !== auction.datasetId
  ) {
    throw new Error('Bound snapshot identity mismatch');
  }

  const scope = {
    leagueId: auction.leagueId,
    season: auction.season,
  };

  const validMetadata = expectedFormat === 'FRESH_SQUAD'
    ? hasFreshSquadSnapshotMetadata(scope, rulebookRow, dataset)
    : expectedFormat === 'OFFICIAL_RETENTION'
      ? hasOfficialRetentionSnapshotMetadata(scope, rulebookRow, dataset)
      : hasCustomRetentionSnapshotMetadata(scope, rulebookRow, dataset);

  if (!validMetadata) {
    throw new Error('Invalid verified bound snapshot metadata');
  }

  const teamPurse = exactSnapshotDecimal(
    rulebookRow.teamPurse,
  );

  if (typeof teamPurse !== 'string') {
    throw new Error('Invalid bound rulebook purse');
  }

  const rulebook = {
    ...rulebookRow,
    teamPurse,
  };

  if (
    typeof rulebook.contentDigest !== 'string' ||
    !matchesSnapshotDigest(
      rulebook.contentDigest,
      calculateRulebookDigest(rulebook),
    )
  ) {
    throw new Error('Bound rulebook digest mismatch');
  }

  const teamRows = await tx.auctionDatasetTeam.findMany({
    where: { datasetId: dataset.id },
  });

  const playerRows = await tx.auctionDatasetPlayer.findMany({
    where: { datasetId: dataset.id },
  });

  assertInventory(teamRows, dataset.id, row => row.teamCode);
  assertInventory(playerRows, dataset.id, row => row.playerId);

  const teams = teamRows.map(row => ({
    ...row,
    officialTotalSpent: exactSnapshotDecimal(
      row.officialTotalSpent,
    ),
    officialRemainingPurse: exactSnapshotDecimal(
      row.officialRemainingPurse,
    ),
  }));

  const players = playerRows.map(row => ({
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

  if (
    typeof dataset.contentDigest !== 'string' ||
    !matchesSnapshotDigest(
      dataset.contentDigest,
      calculateDatasetDigest(dataset, teams, players),
    )
  ) {
    throw new Error('Bound dataset digest mismatch');
  }

  return Object.freeze({
    auction: Object.freeze({ ...auction, format: expectedFormat }),
    rulebook: Object.freeze(rulebook),
    dataset: Object.freeze(dataset),
    teams: Object.freeze(
      teams.map(row => Object.freeze(row)),
    ),
    players: Object.freeze(
      players.map(row => Object.freeze(row)),
    ),
  });
}


/**
 * Read-only Official Retention draft snapshot loader.
 *
 * Requires an authorized caller holding the auction parent lock.
 * Does not publish snapshots, authorize mutations or activate auctions.
 */
export async function loadBoundOfficialRetentionSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return loadVerifiedBoundSnapshots(
    tx, auctionId, 'DRAFT', 'OFFICIAL_RETENTION',
  );
}


/**
 * Read-only Existing League Custom Retention draft loader.
 *
 * Requires an authorized caller holding the auction parent lock.
 * Does not publish snapshots, persist retentions or activate auctions.
 */
export async function loadBoundCustomRetentionSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  const snapshot = await loadVerifiedBoundSnapshots(
    tx, auctionId, 'DRAFT', 'CUSTOM_RETENTION',
  );

  const inventory = buildExistingLeagueCustomRetentionInventory({
    datasetId: snapshot.dataset.id,
    datasetTeams: snapshot.teams,
    datasetPlayers: snapshot.players,
  });

  return Object.freeze({
    ...snapshot,
    inventory,
  });
}

/**
 * Read-only internal Existing League Custom Retention live loader.
 * The caller must authorize access and hold the auction parent lock.
 * No activation, publication or settlement authority is granted.
 */
export async function loadBoundLiveCustomRetentionSnapshots(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  const snapshot = await loadVerifiedBoundSnapshots(
    tx, auctionId, 'LIVE', 'CUSTOM_RETENTION',
  );

  if (snapshot.auction.phase !== 'BIDDING') {
    throw new Error('RTM requires an active bidding context');
  }

  const inventory = buildExistingLeagueCustomRetentionInventory({
    datasetId: snapshot.dataset.id,
    datasetTeams: snapshot.teams,
    datasetPlayers: snapshot.players,
  });

  return Object.freeze({
    ...snapshot,
    inventory,
  });
}

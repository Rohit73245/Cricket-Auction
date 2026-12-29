export interface FreshSquadPoolDatasetPlayer {
  readonly datasetId: string;
  readonly playerId: string;
  readonly playerName: string;

  readonly classification:
    | 'CAPPED'
    | 'UNCAPPED'
    | 'ASSOCIATE'
    | null;

  readonly isOverseas: boolean | null;
  readonly isIndianUncapped: boolean | null;

  readonly historicalTeamCode: string | null;
  readonly officialRetainedTeamCode: string | null;

  readonly isOfficialAuctionListed: boolean;
  readonly isEligibleReleasedPlayer: boolean;

  readonly basePrice: string | null;
  readonly priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK' | null;

  readonly officialSerial: number | null;
  readonly officialSetNumber: number | null;
  readonly officialSetCode: string | null;
}

export interface FreshSquadPoolPolicyInput {
  readonly datasetId: string;

  /**
   * Server-loaded players from the permanently bound dataset.
   * Canonical digest and publication validation are prerequisites.
   */
  readonly datasetPlayers: readonly FreshSquadPoolDatasetPlayer[];

  /**
   * Host-requested exclusions.
   * Application authorization must be enforced by the caller.
   */
  readonly excludedPlayerIds: readonly string[];
}

export interface FreshSquadPoolEntry
  extends FreshSquadPoolDatasetPlayer {
  readonly basePrice: string;
  readonly priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK';
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DECIMAL =
  /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isCanonicalText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim()
  );
}

function isEligible(
  row: FreshSquadPoolDatasetPlayer,
): boolean {
  return (
    row.isOfficialAuctionListed ||
    row.isEligibleReleasedPlayer ||
    row.officialRetainedTeamCode !== null
  );
}

/**
 * Pure, database-independent pool planner.
 *
 * Eligibility is independent of player statistics and selected
 * team ownership. Price and set metadata originate exclusively
 * from the permanently bound verified dataset.
 *
 * This function does not assign queue order, create records,
 * modify snapshots or authorize the caller.
 */
export function buildFreshSquadPlayerPool(
  input: FreshSquadPoolPolicyInput,
): readonly FreshSquadPoolEntry[] {
  if (!isUuid(input.datasetId)) {
    throw new Error('Invalid bound dataset identity');
  }

  if (!Array.isArray(input.datasetPlayers)) {
    throw new Error('Invalid bound player inventory');
  }

  if (!Array.isArray(input.excludedPlayerIds)) {
    throw new Error('Invalid host exclusion list');
  }

  const seen = new Set<string>();
  const eligible = new Map<string, FreshSquadPoolEntry>();

  for (const player of input.datasetPlayers) {
    if (
      !player ||
      player.datasetId !== input.datasetId ||
      !isUuid(player.playerId) ||
      !isCanonicalText(player.playerName) ||
      typeof player.isOfficialAuctionListed !== 'boolean' ||
      typeof player.isEligibleReleasedPlayer !== 'boolean' ||
      (
        player.officialRetainedTeamCode !== null &&
        !isCanonicalText(player.officialRetainedTeamCode)
      )
    ) {
      throw new Error('Invalid bound dataset player');
    }

    if (seen.has(player.playerId)) {
      throw new Error('Duplicate dataset player');
    }

    seen.add(player.playerId);

    if (!isEligible(player)) {
      continue;
    }

    if (
      typeof player.basePrice !== 'string' ||
      !DECIMAL.test(player.basePrice) ||
      player.basePrice === '0.00'
    ) {
      throw new Error('Invalid verified player base price');
    }

    if (
      player.priceSource !== 'OFFICIAL' &&
      player.priceSource !== 'RETAINED_FALLBACK'
    ) {
      throw new Error('Invalid verified price provenance');
    }

    if (
      player.priceSource === 'RETAINED_FALLBACK' &&
      (
        player.isOfficialAuctionListed ||
        player.officialRetainedTeamCode === null ||
        (
          player.classification !== 'CAPPED' &&
          player.classification !== 'UNCAPPED'
        )
      )
    ) {
      throw new Error('Invalid retained fallback price provenance');
    }

    const entry: FreshSquadPoolEntry = Object.freeze({
      datasetId: player.datasetId,
      playerId: player.playerId,
      playerName: player.playerName,
      classification: player.classification,
      isOverseas: player.isOverseas,
      isIndianUncapped: player.isIndianUncapped,
      historicalTeamCode: player.historicalTeamCode,
      officialRetainedTeamCode: player.officialRetainedTeamCode,
      isOfficialAuctionListed: player.isOfficialAuctionListed,
      isEligibleReleasedPlayer: player.isEligibleReleasedPlayer,
      basePrice: player.basePrice,
      priceSource: player.priceSource,
      officialSerial: player.officialSerial,
      officialSetNumber: player.officialSetNumber,
      officialSetCode: player.officialSetCode,
    });

    eligible.set(player.playerId, entry);
  }

  const excluded = new Set<string>();

  for (const playerId of input.excludedPlayerIds) {
    if (!isUuid(playerId)) {
      throw new Error('Invalid excluded player identity');
    }

    if (excluded.has(playerId)) {
      throw new Error('Duplicate excluded player');
    }

    if (!eligible.has(playerId)) {
      throw new Error('Excluded player is not eligible in bound dataset');
    }

    excluded.add(playerId);
  }

  const result = [...eligible.values()].filter(
    player => !excluded.has(player.playerId),
  );

  if (result.length === 0) {
    throw new Error('Fresh Squad player pool cannot be empty');
  }

  return Object.freeze(result);
}

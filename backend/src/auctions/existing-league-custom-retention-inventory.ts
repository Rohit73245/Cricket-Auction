import type {
  FreshSquadPoolDatasetPlayer,
} from './fresh-squad-player-pool.policy.js';

import { exactAuctionMoney } from './shared-auction-rules.js';

export interface PreviousSquadDatasetTeam {
  readonly datasetId: string;
  readonly teamCode: string;
  readonly teamName: string;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalText(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim();
}

function eligibleAuctionCandidate(
  player: FreshSquadPoolDatasetPlayer,
): boolean {
  return player.isOfficialAuctionListed ||
    player.isEligibleReleasedPlayer ||
    player.officialRetainedTeamCode !== null;
}

/**
 * Read-only projection of previously verified dataset inventory.
 *
 * The caller must verify permanent dataset binding and digests.
 * This function does not authorize users, decide retentions,
 * persist records or activate auctions.
 */
export function buildExistingLeagueCustomRetentionInventory<
  T extends FreshSquadPoolDatasetPlayer,
>(
  input: {
    readonly datasetId: string;
    readonly datasetTeams: readonly PreviousSquadDatasetTeam[];
    readonly datasetPlayers: readonly T[];
  },
) {
  if (
    !UUID.test(input.datasetId) ||
    !Array.isArray(input.datasetTeams) ||
    !input.datasetTeams.length ||
    !Array.isArray(input.datasetPlayers) ||
    !input.datasetPlayers.length
  ) {
    throw new Error('Invalid bound previous squad inventory');
  }

  const teams = new Map<string, PreviousSquadDatasetTeam>();
  const squads = new Map<string, Readonly<T>[]>();
  const seenPlayers = new Set<string>();

  const auctionCandidates: Readonly<T>[] = [];
  const allPlayers: Readonly<T>[] = [];

  for (const team of input.datasetTeams) {
    if (
      !team ||
      team.datasetId !== input.datasetId ||
      !canonicalText(team.teamCode) ||
      !canonicalText(team.teamName)
    ) {
      throw new Error('Invalid bound previous squad team');
    }

    if (teams.has(team.teamCode)) {
      throw new Error('Duplicate previous squad team');
    }

    teams.set(team.teamCode, Object.freeze({ ...team }));
    squads.set(team.teamCode, []);
  }

  for (const player of input.datasetPlayers) {
    if (
      !player ||
      player.datasetId !== input.datasetId ||
      !UUID.test(player.playerId) ||
      !canonicalText(player.playerName) ||
      typeof player.isOfficialAuctionListed !== 'boolean' ||
      typeof player.isEligibleReleasedPlayer !== 'boolean' ||
      ![null, 'CAPPED', 'UNCAPPED', 'ASSOCIATE'].includes(
        player.classification,
      ) ||
      ![null, true, false].includes(player.isOverseas) ||
      ![null, true, false].includes(player.isIndianUncapped) ||
      ![null, 'OFFICIAL', 'RETAINED_FALLBACK'].includes(
        player.priceSource,
      )
    ) {
      throw new Error('Invalid bound previous squad player');
    }

    if (seenPlayers.has(player.playerId)) {
      throw new Error('Duplicate previous squad player');
    }

    seenPlayers.add(player.playerId);

    for (const code of [
      player.historicalTeamCode,
      player.officialRetainedTeamCode,
    ]) {
      if (code !== null && !teams.has(code)) {
        throw new Error('Unknown bound previous squad team');
      }
    }

    const immutable: Readonly<T> = Object.freeze({ ...player });

    allPlayers.push(immutable);

    // Historical ownership is distinct from official retained or
    // traded ownership for the upcoming auction.
    if (player.historicalTeamCode !== null) {
      squads.get(player.historicalTeamCode)!.push(immutable);
    }

    if (eligibleAuctionCandidate(player)) {
      auctionCandidates.push(immutable);
    }
  }

  const previousSquads = [...teams.values()].map(team =>
    Object.freeze({
      ...team,
      players: Object.freeze([...squads.get(team.teamCode)!]),
    }),
  );

  return Object.freeze({
    datasetId: input.datasetId,
    previousSquads: Object.freeze(previousSquads),
    allPlayers: Object.freeze(allPlayers),
    auctionCandidates: Object.freeze(auctionCandidates),
  });
}

/**
 * Resolve the auction base price for an eligible released player.
 * The input must come from the verified bound inventory.
 *
 * Retention salary and purse deduction are separate rules.
 */
export function resolveExistingLeagueCustomRetentionAuctionPrice(
  player: FreshSquadPoolDatasetPlayer,
): Readonly<{
  basePrice: string;
  priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK';
}> {
  if (!eligibleAuctionCandidate(player)) {
    throw new Error('Player is not an eligible auction candidate');
  }

  if (player.priceSource === 'OFFICIAL') {
    if (
      player.basePrice === null ||
      exactAuctionMoney(player.basePrice) <= 0n
    ) {
      throw new Error('Invalid official auction price');
    }

    return Object.freeze({
      basePrice: player.basePrice,
      priceSource: 'OFFICIAL',
    });
  }

  if (player.isOfficialAuctionListed) {
    throw new Error('Official auction-listed player requires official price');
  }

  if (
    !player.isEligibleReleasedPlayer &&
    player.officialRetainedTeamCode === null
  ) {
    throw new Error('Unverified released-player eligibility');
  }

  let fallback: string;

  switch (player.classification) {
    case 'CAPPED':
      fallback = '20000000.00';
      break;

    case 'UNCAPPED':
      fallback = '5000000.00';
      break;

    default:
      throw new Error(
        'Verified classification required for released-player fallback',
      );
  }

  if (player.priceSource === 'RETAINED_FALLBACK') {
    if (player.basePrice !== fallback) {
      throw new Error('Verified fallback price mismatch');
    }
  } else if (
    player.priceSource !== null ||
    player.basePrice !== null
  ) {
    throw new Error('Unverified auction price provenance');
  }

  return Object.freeze({
    basePrice: fallback,
    priceSource: 'RETAINED_FALLBACK',
  });
}

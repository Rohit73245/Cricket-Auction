import type {
  FreshSquadPoolDatasetPlayer,
} from './fresh-squad-player-pool.policy.js';

import {
  buildExistingLeagueCustomRetentionInventory,
  resolveExistingLeagueCustomRetentionAuctionPrice,
  type PreviousSquadDatasetTeam,
} from './existing-league-custom-retention-inventory.js';

import {
  calculateCustomRetentionSlots,
  type RetentionClassification,
  type RetentionSelection,
} from './custom-retention-slot-policy.js';

export interface ExistingLeagueRetentionEligibilityInput {
  readonly datasetId: string;
  readonly datasetTeams: readonly PreviousSquadDatasetTeam[];
  readonly datasetPlayers: readonly FreshSquadPoolDatasetPlayer[];
  readonly participatingTeamCodes: readonly string[];
  readonly maximumSquadSize: number;
  readonly retentions: readonly RetentionSelection[];
}

function fail(reason: string): never {
  throw new Error(`Invalid existing league retention: ${reason}`);
}

function classification(
  player: FreshSquadPoolDatasetPlayer,
): RetentionClassification | null {
  if (
    player.classification === 'CAPPED' &&
    player.isIndianUncapped !== true
  ) {
    return 'CAPPED';
  }

  if (
    player.classification === 'UNCAPPED' &&
    player.isIndianUncapped === true &&
    player.isOverseas === false
  ) {
    return 'INDIAN_UNCAPPED';
  }

  return null;
}

/**
 * Pure eligibility projection.
 *
 * Caller must provide permanently bound, published,
 * digest-verified dataset rows and authorized selections.
 *
 * Does not finalize retention salary, purse deductions,
 * player allocations, RTM exercise or auction activation.
 */
export function buildExistingLeagueRetentionEligibility(
  input: ExistingLeagueRetentionEligibilityInput,
) {
  const inventory =
    buildExistingLeagueCustomRetentionInventory({
      datasetId: input.datasetId,
      datasetTeams: input.datasetTeams,
      datasetPlayers: input.datasetPlayers,
    });

  const knownTeams = new Set(
    inventory.previousSquads.map(team => team.teamCode),
  );

  const participating = new Set(
    input.participatingTeamCodes,
  );

  if (
    participating.size < 2 ||
    participating.size !== input.participatingTeamCodes.length
  ) {
    fail('participating teams');
  }

  for (const code of participating) {
    if (!knownTeams.has(code)) {
      fail('unknown participating team');
    }
  }

  const candidates = new Map(
    inventory.auctionCandidates.map(player => [
      player.playerId, player,
    ]),
  );

  const previousPlayers = inventory.auctionCandidates
    .filter(player => player.historicalTeamCode !== null)
    .map(player => ({
      playerKey: player.playerId,
      previousTeamCode: player.historicalTeamCode!,
      classification: classification(player),
    }));

  const slots = calculateCustomRetentionSlots({
    rules: {
      mode: 'EXISTING_LEAGUE',
      maximumSquadSize: input.maximumSquadSize,
    },
    teamCodes: input.participatingTeamCodes,
    previousPlayers,
    retentions: input.retentions,
  });

  const selected = new Set<string>();

  const retainedPlayers = input.retentions.map(selection => {
    const player = candidates.get(selection.playerKey);

    if (
      !player ||
      player.historicalTeamCode !== selection.teamCode
    ) {
      fail('retention previous-team mismatch');
    }

    const category = classification(player);

    if (!category) fail('unverified retention classification');

    selected.add(player.playerId);

    return Object.freeze({
      playerId: player.playerId,
      teamCode: selection.teamCode,
      classification: category,
      isOverseas: player.isOverseas,
    });
  });

  const releasedByParticipatingTeams: Array<Readonly<{
    playerId: string;
    basePrice: string;
    priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK';
    rtmEligibleFormerTeamCode: string;
  }>> = [];

  const officialListedWithoutFormerTeam: Array<Readonly<{
    playerId: string;
    basePrice: string;
    priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK';
    rtmEligibleFormerTeamCode: null;
  }>> = [];

  const releasedByNonParticipatingTeams: Array<Readonly<{
    playerId: string;
    formerTeamCode: string;
    basePrice: string;
    priceSource: 'OFFICIAL' | 'RETAINED_FALLBACK';
    rtmEligibleFormerTeamCode: null;
  }>> = [];

  const pendingNonParticipatingCandidates: string[] = [];

  for (const player of inventory.auctionCandidates) {
    if (selected.has(player.playerId)) continue;

    if (
      player.historicalTeamCode !== null &&
      participating.has(player.historicalTeamCode)
    ) {
      const price =
        resolveExistingLeagueCustomRetentionAuctionPrice(player);

      releasedByParticipatingTeams.push(Object.freeze({
        playerId: player.playerId,
        ...price,
        rtmEligibleFormerTeamCode: player.historicalTeamCode,
      }));

      continue;
    }

    if (
      player.historicalTeamCode === null &&
      player.isOfficialAuctionListed
    ) {
      const price =
        resolveExistingLeagueCustomRetentionAuctionPrice(player);

      officialListedWithoutFormerTeam.push(Object.freeze({
        playerId: player.playerId,
        ...price,
        rtmEligibleFormerTeamCode: null,
      }));

      continue;
    }

    if (player.historicalTeamCode !== null) {
      const price =
        resolveExistingLeagueCustomRetentionAuctionPrice(player);

      releasedByNonParticipatingTeams.push(Object.freeze({
        playerId: player.playerId,
        formerTeamCode: player.historicalTeamCode,
        ...price,
        rtmEligibleFormerTeamCode: null,
      }));

      continue;
    }

    // Preserve unresolved historical ownership rather than
    // inventing a former team or an RTM entitlement.
    pendingNonParticipatingCandidates.push(player.playerId);
  }

  if (
    retainedPlayers.length +
    releasedByParticipatingTeams.length +
    releasedByNonParticipatingTeams.length +
    officialListedWithoutFormerTeam.length +
    pendingNonParticipatingCandidates.length
    !== inventory.auctionCandidates.length
  ) {
    fail('official candidate reconciliation');
  }

  return Object.freeze({
    datasetId: input.datasetId,
    slotPlan: slots,
    retainedPlayers: Object.freeze(retainedPlayers),
    releasedByParticipatingTeams:
      Object.freeze(releasedByParticipatingTeams),
    releasedByNonParticipatingTeams:
      Object.freeze(releasedByNonParticipatingTeams),
    officialListedWithoutFormerTeam:
      Object.freeze(officialListedWithoutFormerTeam),
    pendingNonParticipatingCandidates:
      Object.freeze(pendingNonParticipatingCandidates),
  });
}

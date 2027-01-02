import {
  calculateCustomRetentionSlots,
} from './custom-retention-slot-policy.js';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

type SlotInput =
  Parameters<typeof calculateCustomRetentionSlots>[0];

type SlotSelection = SlotInput['retentions'][number];

type DenialReason =
  | 'FORMAT_NOT_SUPPORTED'
  | 'RTM_DISABLED'
  | 'AUCTION_MISMATCH'
  | 'PLAYER_NOT_ELIGIBLE'
  | 'FORMER_TEAM_MISMATCH'
  | 'TEAM_NOT_PARTICIPATING'
  | 'TEAM_WITHOUT_OWNER'
  | 'FORMER_TEAM_ALREADY_LEADING'
  | 'ALREADY_ACQUIRED'
  | 'NO_RTM_ENTITLEMENT'
  | 'SLOT_OR_CLASSIFICATION_LIMIT'
  | 'SQUAD_COMPLETE'
  | 'SQUAD_CAPACITY'
  | 'INSUFFICIENT_PURSE'
  | 'SHARED_PURCHASE_RESTRICTION';

export interface CustomRetentionRtmEligibilityInput {
  readonly auctionId: string;

  readonly format:
    | 'CUSTOM_RETENTION'
    | 'OFFICIAL_RETENTION'
    | 'FRESH_SQUAD';

  /**
   * Initial retention selections and previous-player inventory.
   * These must originate from verified server-side auction data.
   */
  readonly slots: SlotInput;

  /**
   * Successfully settled RTM acquisitions only.
   * Declined or pending RTM attempts must not consume a slot.
   */
  readonly successfulRtmSelections: readonly SlotSelection[];

  readonly player: {
    readonly auctionId: string;
    readonly playerKey: string;
    readonly rtmEligibleFormerTeamCode: string | null;
    readonly disposition: 'RETAINED' | 'AUCTION_POOL';
  };

  readonly formerTeam: {
    readonly auctionId: string;
    readonly teamCode: string;
    readonly ownerUserId: string | null;
    readonly remainingPurse: string;
    readonly squadSize: number;
    readonly squadCompleted: boolean;
  };

  readonly highestBidTeam: {
    readonly auctionId: string;
    readonly teamCode: string;
  };

  readonly matchPrice: string;

  /**
   * Result of the existing shared squad-composition, financial
   * reserve and purchase eligibility checks.
   *
   * Must be calculated inside the authorized live transaction.
   * Never accept this value from a client request.
   */
  readonly sharedPurchaseEligible: boolean;
}

export type CustomRetentionRtmEligibility =
  | Readonly<{
      eligible: false;
      reason: DenialReason;
    }>
  | Readonly<{
      eligible: true;
      playerKey: string;
      formerTeamCode: string;
      matchPrice: string;
      remainingEntitlementBefore: number;
      remainingEntitlementAfterMatch: number;
    }>;

function denied(
  reason: DenialReason,
): CustomRetentionRtmEligibility {
  return Object.freeze({
    eligible: false as const,
    reason,
  });
}

/**
 * Internal pure policy.
 *
 * This function neither authorizes a session nor persists a bid,
 * consumes an RTM, or settles an auction player.
 *
 * All supplied facts must be loaded from authoritative storage
 * while holding the existing auction transaction lock.
 * The policy must be evaluated again against current data before
 * any successful RTM settlement.
 */
export function evaluateCustomRetentionRtmEligibility(
  input: CustomRetentionRtmEligibilityInput,
): CustomRetentionRtmEligibility {
  if (input.format !== 'CUSTOM_RETENTION') {
    return denied('FORMAT_NOT_SUPPORTED');
  }

  if (
    input.slots.rules.mode === 'CUSTOM' &&
    !input.slots.rules.rtmEnabled
  ) {
    return denied('RTM_DISABLED');
  }

  if (
    !input.auctionId ||
    input.player.auctionId !== input.auctionId ||
    input.formerTeam.auctionId !== input.auctionId ||
    input.highestBidTeam.auctionId !== input.auctionId
  ) {
    return denied('AUCTION_MISMATCH');
  }

  const formerCode = input.player.rtmEligibleFormerTeamCode;

  if (
    input.player.disposition !== 'AUCTION_POOL' ||
    !formerCode
  ) {
    return denied('PLAYER_NOT_ELIGIBLE');
  }

  const previousPlayer = input.slots.previousPlayers.find(
    player => player.playerKey === input.player.playerKey,
  );

  if (
    !previousPlayer ||
    previousPlayer.previousTeamCode !== formerCode ||
    input.formerTeam.teamCode !== formerCode
  ) {
    return denied('FORMER_TEAM_MISMATCH');
  }

  if (
    !input.slots.teamCodes.includes(formerCode) ||
    !input.slots.teamCodes.includes(
      input.highestBidTeam.teamCode,
    )
  ) {
    return denied('TEAM_NOT_PARTICIPATING');
  }

  if (!input.formerTeam.ownerUserId) {
    return denied('TEAM_WITHOUT_OWNER');
  }

  if (input.highestBidTeam.teamCode === formerCode) {
    return denied('FORMER_TEAM_ALREADY_LEADING');
  }

  const consumed: readonly SlotSelection[] = [
    ...input.slots.retentions,
    ...input.successfulRtmSelections,
  ];

  // Validate finalized retention and settled RTM history using
  // the existing canonical slot policy. Invalid stored history
  // is an integrity failure and must not produce eligibility.
  const current = calculateCustomRetentionSlots({
    ...input.slots,
    retentions: consumed,
  });

  if (
    consumed.some(
      entry => entry.playerKey === input.player.playerKey,
    )
  ) {
    return denied('ALREADY_ACQUIRED');
  }

  const team = current.teams.find(
    entry => entry.teamCode === formerCode,
  );

  if (!team || team.rtmEntitlementIfFinalized <= 0) {
    return denied('NO_RTM_ENTITLEMENT');
  }

  if (input.formerTeam.squadCompleted) {
    return denied('SQUAD_COMPLETE');
  }

  const squadSize = input.formerTeam.squadSize;

  if (
    !Number.isSafeInteger(squadSize) ||
    squadSize < team.retainedCount
  ) {
    throw new Error('Invalid authoritative RTM squad count');
  }

  if (squadSize >= input.slots.rules.maximumSquadSize) {
    return denied('SQUAD_CAPACITY');
  }

  const remainingPurse = exactAuctionMoney(
    input.formerTeam.remainingPurse,
  );

  const price = exactAuctionMoney(input.matchPrice);

  if (price <= 0n) {
    throw new Error('Invalid authoritative RTM match price');
  }

  if (price > remainingPurse) {
    return denied('INSUFFICIENT_PURSE');
  }

  if (input.sharedPurchaseEligible !== true) {
    return denied('SHARED_PURCHASE_RESTRICTION');
  }

  // A successful RTM uses the same combined retention slot
  // accounting. The initial retained roster itself remains
  // unchanged; this simulated selection only checks limits.
  const proposed: SlotSelection = {
    playerKey: input.player.playerKey,
    teamCode: formerCode,
  };

  let next: ReturnType<typeof calculateCustomRetentionSlots>;

  try {
    next = calculateCustomRetentionSlots({
      ...input.slots,
      retentions: [...consumed, proposed],
    });
  } catch {
    return denied('SLOT_OR_CLASSIFICATION_LIMIT');
  }

  const nextTeam = next.teams.find(
    entry => entry.teamCode === formerCode,
  );

  if (
    !nextTeam ||
    nextTeam.rtmEntitlementIfFinalized !==
      team.rtmEntitlementIfFinalized - 1
  ) {
    throw new Error('RTM entitlement reconciliation failed');
  }

  return Object.freeze({
    eligible: true as const,
    playerKey: input.player.playerKey,
    formerTeamCode: formerCode,
    matchPrice: input.matchPrice,
    remainingEntitlementBefore: team.rtmEntitlementIfFinalized,
    remainingEntitlementAfterMatch:
      nextTeam.rtmEntitlementIfFinalized,
  });
}

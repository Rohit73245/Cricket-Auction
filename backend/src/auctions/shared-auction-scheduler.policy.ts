import { ConflictException } from '@nestjs/common';

/**
 * Shared locked-state eligibility for automatic auction timers.
 *
 * Formatted auctions remain disabled until their lifecycle,
 * progression and final-review safeguards are integrated.
 */

export type SharedSchedulerPhase =
  | 'BIDDING'
  | 'SET_PREPARATION';

export interface SharedSchedulerAuctionState {
  readonly format?: string | null;
  readonly mode?: string | null;
  readonly status?: string | null;
  readonly phase?: string | null;
}

export function isSharedAuctionSchedulerEligible(
  auction: SharedSchedulerAuctionState | null | undefined,
  expectedPhase: SharedSchedulerPhase,
): boolean {
  if (
    !auction ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== expectedPhase
  ) {
    return false;
  }

  if (
    expectedPhase !== 'BIDDING' &&
    expectedPhase !== 'SET_PREPARATION'
  ) {
    return false;
  }

  // Legacy processing remains enabled.
  // Every formatted or unknown auction fails closed.
  return auction.format === null;
}


/**
 * Prevent formatted auctions from entering legacy automatic
 * completion before the formatted lifecycle is integrated.
 *
 * This assertion must execute inside the parent-locked
 * settlement transaction, before any completion write.
 */
export function assertLegacyAutomaticCompletionAllowed(
  auction: SharedSchedulerAuctionState | null | undefined,
): void {
  if (
    !auction ||
    auction.format !== null ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== 'BIDDING'
  ) {
    throw new ConflictException(
      'Automatic legacy completion is not allowed for this auction state.',
    );
  }
}

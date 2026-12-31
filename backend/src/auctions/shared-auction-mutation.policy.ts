import { ConflictException } from '@nestjs/common';

export interface SharedAuctionMutationState {
  readonly status?: string | null;
  readonly phase?: string | null;
  readonly emergencyPausedAt?: Date | null;
  readonly emergencyPauseRemainingMs?: number | null;
  readonly emergencyPausePhase?: string | null;
  readonly emergencyPausePlayerId?: string | null;
}

export type SharedAuctionMutationPhase =
  | 'BIDDING'
  | 'SET_PREPARATION';

/**
 * Must be evaluated against persisted auction state
 * inside the parent-locked mutation transaction.
 */
export function assertSharedAuctionMutationAllowed(
  auction: SharedAuctionMutationState | null | undefined,
  expectedPhase: SharedAuctionMutationPhase,
): void {
  if (
    expectedPhase !== 'BIDDING' &&
    expectedPhase !== 'SET_PREPARATION'
  ) {
    throw new ConflictException(
      'Unsupported auction mutation phase.',
    );
  }

  if (
    !auction ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== expectedPhase
  ) {
    throw new ConflictException(
      'Auction mutation requires an active matching phase.',
    );
  }

  if (
    auction.emergencyPausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null
  ) {
    throw new ConflictException(
      'Auction mutation blocked by emergency pause metadata.',
    );
  }
}

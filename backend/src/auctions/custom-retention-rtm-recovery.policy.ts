import {
  RTM_WINDOW_MS,
  type RtmDecisionState,
} from './custom-retention-rtm-decision.js';

import {
  captureRtmPause,
} from './custom-retention-rtm-pause.policy.js';

export interface RtmRecoveryAuction {
  readonly id: string;
  readonly status: string;
  readonly phase: string;
  readonly emergencyPausedAt: Date | null;
  readonly emergencyPauseRemainingMs: number | null;
  readonly emergencyPausePhase: string | null;
  readonly emergencyPausePlayerId: string | null;
}

function reject(): never {
  throw new Error('Invalid RTM recovery state.');
}

/**
 * Read-only projection. The caller must authorize access and
 * load the parent, live player and decision consistently.
 * This function does not authorize mutations or timer expiry.
 */
export function recoverRtmDecision(
  auction: RtmRecoveryAuction,
  livePlayerId: string,
  decision: RtmDecisionState,
  nowMs: number,
) {
  if (
    auction.id !== decision.auctionId ||
    livePlayerId !== decision.auctionPlayerId ||
    auction.phase !== 'BIDDING' ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    !Number.isSafeInteger(decision.openedAtMs) ||
    decision.openedAtMs < 0 ||
    !Number.isSafeInteger(decision.revision) ||
    decision.revision < 0 ||
    decision.outcome !== null ||
    decision.winningTeamId !== null ||
    ![
      'FORMER_TEAM_EXERCISE',
      'HIGHEST_BIDDER_FINAL_PRICE',
      'FORMER_TEAM_MATCH',
    ].includes(decision.phase)
  ) reject();

  const deadline = decision.deadlineAtMs;

  if (
    deadline === null ||
    !Number.isSafeInteger(deadline) ||
    deadline !== decision.openedAtMs + RTM_WINDOW_MS ||
    nowMs < decision.openedAtMs
  ) reject();

  const pausedAt = auction.emergencyPausedAt;

  if (auction.status === 'PAUSED') {
    if (
      !(pausedAt instanceof Date) ||
      !Number.isSafeInteger(pausedAt.getTime()) ||
      pausedAt.getTime() > nowMs ||
      auction.emergencyPausePhase !== 'BIDDING' ||
      auction.emergencyPausePlayerId !== livePlayerId
    ) reject();

    const frozen = captureRtmPause(
      decision, pausedAt.getTime(),
    );

    if (
      frozen.remainingMs !== auction.emergencyPauseRemainingMs
    ) reject();

    return Object.freeze({
      auctionId: decision.auctionId,
      auctionPlayerId: decision.auctionPlayerId,
      phase: decision.phase,
      revision: decision.revision,
      formerTeamId: decision.formerTeamId,
      highestBidderTeamId: decision.highestBidderTeamId,
      currentPrice: decision.currentPrice,
      paused: true,
      remainingMs: frozen.remainingMs,
      deadlineAtMs: null,
      expired: false,
    });
  }

  if (
    auction.status !== 'ACTIVE' ||
    pausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null
  ) reject();

  return Object.freeze({
    auctionId: decision.auctionId,
    auctionPlayerId: decision.auctionPlayerId,
    phase: decision.phase,
    revision: decision.revision,
    formerTeamId: decision.formerTeamId,
    highestBidderTeamId: decision.highestBidderTeamId,
    currentPrice: decision.currentPrice,
    paused: false,
    remainingMs: Math.max(0, deadline - nowMs),
    deadlineAtMs: deadline,
    expired: nowMs >= deadline,
  });
}

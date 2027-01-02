import {
  RTM_WINDOW_MS,
  type RtmDecisionState,
} from './custom-retention-rtm-decision.js';

export interface RtmPauseClock {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly phase: RtmDecisionState['phase'];
  readonly revision: number;
  readonly pausedAtMs: number;
  readonly remainingMs: number;
}

function requireClock(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 ||
      value > Number.MAX_SAFE_INTEGER - RTM_WINDOW_MS) {
    throw new Error('Invalid RTM pause clock.');
  }
}

function requirePending(state: RtmDecisionState): number {
  if (
    ![
      'FORMER_TEAM_EXERCISE',
      'HIGHEST_BIDDER_FINAL_PRICE',
      'FORMER_TEAM_MATCH',
    ].includes(state.phase) ||
    state.deadlineAtMs === null ||
    state.outcome !== null ||
    state.winningTeamId !== null ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 0 ||
    state.revision >= 2147483647
  ) {
    throw new Error('RTM decision cannot be paused.');
  }

  requireClock(state.openedAtMs);
  requireClock(state.deadlineAtMs);

  if (state.deadlineAtMs !== state.openedAtMs + RTM_WINDOW_MS) {
    throw new Error('Invalid RTM decision window.');
  }

  return state.deadlineAtMs;
}

export function captureRtmPause(
  state: RtmDecisionState,
  nowMs: number,
): RtmPauseClock {
  requireClock(nowMs);
  const deadline = requirePending(state);
  const remainingMs = deadline - nowMs;

  if (
    nowMs < state.openedAtMs ||
    remainingMs <= 0 ||
    remainingMs > RTM_WINDOW_MS
  ) {
    throw new Error('RTM decision window is unavailable.');
  }

  return Object.freeze({
    auctionId: state.auctionId,
    auctionPlayerId: state.auctionPlayerId,
    phase: state.phase,
    revision: state.revision,
    pausedAtMs: nowMs,
    remainingMs,
  });
}

/**
 * Pure clock restoration only.
 * Caller must verify persisted pause metadata, authorize the host,
 * lock the parent auction and atomically consume the pause record.
 */
export function restoreRtmPause(
  state: RtmDecisionState,
  pause: RtmPauseClock,
  nowMs: number,
): RtmDecisionState {
  requireClock(nowMs);
  requireClock(pause.pausedAtMs);
  const deadline = requirePending(state);

  if (
    pause.auctionId !== state.auctionId ||
    pause.auctionPlayerId !== state.auctionPlayerId ||
    pause.phase !== state.phase ||
    pause.revision !== state.revision ||
    nowMs < pause.pausedAtMs ||
    pause.pausedAtMs < state.openedAtMs ||
    !Number.isSafeInteger(pause.remainingMs) ||
    pause.remainingMs <= 0 ||
    pause.remainingMs > RTM_WINDOW_MS ||
    deadline - pause.pausedAtMs !== pause.remainingMs
  ) {
    throw new Error('Invalid persisted RTM pause.');
  }

  const restoredDeadline = nowMs + pause.remainingMs;

  return Object.freeze({
    ...state,
    revision: state.revision + 1,
    openedAtMs: restoredDeadline - RTM_WINDOW_MS,
    deadlineAtMs: restoredDeadline,
  });
}

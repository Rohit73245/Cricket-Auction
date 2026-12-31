import {
  ConflictException,
} from '@nestjs/common';

export interface FreshSquadExhaustionState {
  readonly format: string;
  readonly mode: string;
  readonly status: string;
  readonly phase: string;
  readonly livePlayerCount: number;
  readonly queuedPlayerCount: number;
  readonly totalTeamCount: number;
  readonly completedTeamCount: number;
  readonly eligibleUnsoldPlayerCount: number;
}

export type FreshSquadExhaustionDecision =
  | 'CONTINUE_QUEUE'
  | 'FINAL_REVIEW_REQUIRED'
  | 'REAUCTION_AVAILABLE'
  | 'INCOMPLETE_SQUADS';

/**
 * Decision only. The caller must derive all counts from
 * verified persisted state under the auction parent lock.
 *
 * Never completes an auction, modifies a squad, changes
 * a queue, or automatically starts a reauction.
 */
export function planFreshSquadPoolExhaustion(
  state: FreshSquadExhaustionState,
): FreshSquadExhaustionDecision {
  if (
    !state ||
    state.format !== 'FRESH_SQUAD' ||
    state.mode !== 'EXISTING_LEAGUE' ||
    state.status !== 'ACTIVE' ||
    state.phase !== 'BIDDING'
  ) {
    throw new ConflictException(
      'Invalid pool exhaustion state.',
    );
  }

  const counts = [
    state.livePlayerCount,
    state.queuedPlayerCount,
    state.totalTeamCount,
    state.completedTeamCount,
    state.eligibleUnsoldPlayerCount,
  ];

  if (
    counts.some(
      count => !Number.isSafeInteger(count) || count < 0,
    ) ||
    state.totalTeamCount < 2 ||
    state.completedTeamCount > state.totalTeamCount ||
    state.livePlayerCount !== 0
  ) {
    throw new ConflictException(
      'Invalid pool exhaustion inventory.',
    );
  }

  if (
    state.completedTeamCount === state.totalTeamCount
  ) {
    return 'FINAL_REVIEW_REQUIRED';
  }

  if (state.queuedPlayerCount > 0) {
    return 'CONTINUE_QUEUE';
  }

  if (state.eligibleUnsoldPlayerCount > 0) {
    return 'REAUCTION_AVAILABLE';
  }

  return 'INCOMPLETE_SQUADS';
}

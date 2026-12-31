import { ConflictException } from '@nestjs/common';

export const FINAL_REVIEW_DURATION_MS = 60_000;

export interface CompletionTransitionState {
  readonly totalTeamCount: number;
  readonly completedTeamCount: number;
  readonly incompleteTeamCount: number;
  readonly allTeamsCompleted: boolean;
  readonly stopNewPlayerActivation: boolean;
  readonly readyForFinalReview: boolean;
  readonly hasOutstandingSettlement: boolean;
  readonly hasOutstandingRtmObligation: boolean;
}

export type CompletionTransition =
  | {
      readonly action: 'CONTINUE';
      readonly allowNewPlayerActivation: true;
    }
  | {
      readonly action: 'RESOLVE_OUTSTANDING';
      readonly allowNewPlayerActivation: false;
    }
  | {
      readonly action: 'ENTER_FINAL_REVIEW';
      readonly allowNewPlayerActivation: false;
      readonly phase: 'FINAL_REVIEW';
      readonly finalReviewStartedAt: string;
      readonly finalReviewEndsAt: string;
      readonly durationMs: number;
    };

function reject(reason: string): never {
  throw new ConflictException(
    `Invalid auction completion transition: ${reason}.`,
  );
}

function validCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

/**
 * Pure transition planner for trusted completion state.
 *
 * The caller must derive state under the parent auction
 * lock and persist any transition atomically.
 *
 * This function does not authorize a caller, settle a
 * player, change an auction phase, or close an auction.
 */
export function planSquadCompletionTransition(
  state: CompletionTransitionState,
  now: Date,
): CompletionTransition {
  if (
    !state ||
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  ) {
    reject('invalid input');
  }

  if (
    !validCount(state.totalTeamCount) ||
    state.totalTeamCount === 0 ||
    !validCount(state.completedTeamCount) ||
    !validCount(state.incompleteTeamCount) ||
    state.completedTeamCount > state.totalTeamCount ||
    state.incompleteTeamCount !==
      state.totalTeamCount - state.completedTeamCount
  ) {
    reject('invalid team counts');
  }

  const flags = [
    state.allTeamsCompleted,
    state.stopNewPlayerActivation,
    state.readyForFinalReview,
    state.hasOutstandingSettlement,
    state.hasOutstandingRtmObligation,
  ];

  if (flags.some(flag => typeof flag !== 'boolean')) {
    reject('invalid lifecycle flags');
  }

  const allCompleted =
    state.completedTeamCount === state.totalTeamCount;

  const outstanding =
    state.hasOutstandingSettlement ||
    state.hasOutstandingRtmObligation;

  if (
    state.allTeamsCompleted !== allCompleted ||
    state.stopNewPlayerActivation !== allCompleted ||
    state.readyForFinalReview !==
      (allCompleted && !outstanding)
  ) {
    reject('inconsistent lifecycle state');
  }

  if (!allCompleted) {
    return Object.freeze({
      action: 'CONTINUE',
      allowNewPlayerActivation: true,
    });
  }

  if (outstanding) {
    return Object.freeze({
      action: 'RESOLVE_OUTSTANDING',
      allowNewPlayerActivation: false,
    });
  }

  const deadline = new Date(
    now.getTime() + FINAL_REVIEW_DURATION_MS,
  );

  if (!Number.isFinite(deadline.getTime())) {
    reject('invalid final review deadline');
  }

  return Object.freeze({
    action: 'ENTER_FINAL_REVIEW',
    allowNewPlayerActivation: false,
    phase: 'FINAL_REVIEW',
    finalReviewStartedAt: now.toISOString(),
    finalReviewEndsAt: deadline.toISOString(),
    durationMs: FINAL_REVIEW_DURATION_MS,
  });
}

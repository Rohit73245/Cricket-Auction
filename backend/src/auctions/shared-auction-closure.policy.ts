import { ConflictException } from '@nestjs/common';

import {
  FINAL_REVIEW_DURATION_MS,
} from './shared-auction-final-review.policy.js';

export type FinalReviewClosureTrigger =
  | 'HOST_REQUEST'
  | 'AUTOMATIC';

export interface FinalReviewClosureState {
  readonly id: unknown;
  readonly format: unknown;
  readonly mode: unknown;
  readonly status: unknown;
  readonly phase: unknown;
  readonly datasetId: unknown;
  readonly rulebookId: unknown;
  readonly leagueRulesId: unknown;
  readonly configurationLockedAt: unknown;
  readonly queueFinalizedAt: unknown;
  readonly currentSetNumber: unknown;
  readonly preparationEndsAt: unknown;
  readonly finalReviewStartedAt: unknown;
  readonly finalReviewEndsAt: unknown;
  readonly emergencyPausedAt: unknown;
  readonly emergencyPauseRemainingMs: unknown;
  readonly emergencyPausePhase: unknown;
  readonly emergencyPausePlayerId: unknown;
}

function reject(reason: string): never {
  throw new ConflictException(
    `Invalid final review closure: ${reason}.`,
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function validIdentifier(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

/**
 * Pure Fresh Squad closure-window policy.
 *
 * The caller must independently authorize host requests,
 * acquire the parent auction lock, verify the bound
 * snapshots and validate the complete persisted inventory.
 *
 * The clock must originate from the trusted server,
 * never from an HTTP or WebSocket request.
 *
 * Passing this policy alone does not authorize closure.
 * No database changes or scheduler operations occur here.
 */
export function assertFinalReviewClosureWindow(
  state: FinalReviewClosureState,
  trigger: unknown,
  now: Date,
): void {
  if (
    trigger !== 'HOST_REQUEST' &&
    trigger !== 'AUTOMATIC'
  ) {
    reject('unsupported closure trigger');
  }

  if (!state || !validDate(now)) {
    reject('invalid closure input');
  }

  if (
    !validIdentifier(state.id) ||
    state.format !== 'FRESH_SQUAD' ||
    state.mode !== 'EXISTING_LEAGUE' ||
    state.status !== 'ACTIVE' ||
    state.phase !== 'FINAL_REVIEW' ||
    !validIdentifier(state.datasetId) ||
    !validIdentifier(state.rulebookId) ||
    state.leagueRulesId !== null
  ) {
    reject('unsupported auction state');
  }

  if (
    !validDate(state.configurationLockedAt) ||
    !validDate(state.queueFinalizedAt) ||
    !validDate(state.finalReviewStartedAt) ||
    !validDate(state.finalReviewEndsAt)
  ) {
    reject('invalid lifecycle timestamps');
  }

  const locked =
    state.configurationLockedAt.getTime();

  const finalized =
    state.queueFinalizedAt.getTime();

  const started =
    state.finalReviewStartedAt.getTime();

  const ends =
    state.finalReviewEndsAt.getTime();

  const currentTime = now.getTime();

  if (
    finalized < locked ||
    started < finalized ||
    currentTime < started ||
    ends - started !== FINAL_REVIEW_DURATION_MS
  ) {
    reject('inconsistent final review timestamps');
  }

  if (
    state.currentSetNumber !== null ||
    state.preparationEndsAt !== null ||
    state.emergencyPausedAt !== null ||
    state.emergencyPauseRemainingMs !== null ||
    state.emergencyPausePhase !== null ||
    state.emergencyPausePlayerId !== null
  ) {
    reject('unresolved timer or pause state');
  }

  if (
    trigger === 'AUTOMATIC' &&
    currentTime < ends
  ) {
    reject('final review deadline has not elapsed');
  }
}

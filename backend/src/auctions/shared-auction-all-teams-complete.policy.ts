import { ConflictException } from '@nestjs/common';

import {
  isSquadCompleted,
  type PersistedSquadCompletion,
} from './shared-auction-completed-team.policy.js';

export interface ParticipatingSquad
  extends PersistedSquadCompletion {
  readonly id: string;
  readonly auctionId: string;
}

export interface AllTeamsCompletionState {
  readonly auctionId: string;
  readonly expectedTeamIds: readonly string[];
  readonly teams: readonly ParticipatingSquad[];
  readonly hasOutstandingSettlement: boolean;
  readonly hasOutstandingRtmObligation: boolean;
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function reject(reason: string): never {
  throw new ConflictException(
    `Invalid all-team completion state: ${reason}.`,
  );
}

/**
 * Pure shared lifecycle policy.
 *
 * Expected team identifiers must originate from trusted,
 * permanently bound auction configuration.
 *
 * The caller must obtain a consistent state under the
 * parent auction lock. This policy performs no writes.
 */
export function evaluateAllTeamsCompletion(
  state: AllTeamsCompletionState,
) {
  if (
    !state ||
    !validIdentifier(state.auctionId) ||
    !Array.isArray(state.expectedTeamIds) ||
    !Array.isArray(state.teams) ||
    typeof state.hasOutstandingSettlement !== 'boolean' ||
    typeof state.hasOutstandingRtmObligation !== 'boolean'
  ) {
    reject('invalid input');
  }

  if (state.expectedTeamIds.length === 0) {
    reject('empty participating team inventory');
  }

  const expected = new Set<string>();

  for (const id of state.expectedTeamIds) {
    if (!validIdentifier(id) || expected.has(id)) {
      reject('invalid expected team inventory');
    }

    expected.add(id);
  }

  if (state.teams.length !== expected.size) {
    reject('participating team count mismatch');
  }

  const seen = new Set<string>();

  let completedTeamCount = 0;

  for (const team of state.teams) {
    if (
      !team ||
      !validIdentifier(team.id) ||
      team.auctionId !== state.auctionId ||
      !expected.has(team.id) ||
      seen.has(team.id)
    ) {
      reject('invalid participating team');
    }

    seen.add(team.id);

    if (isSquadCompleted(team)) {
      completedTeamCount += 1;
    }
  }

  const totalTeamCount = expected.size;

  const allTeamsCompleted =
    completedTeamCount === totalTeamCount;

  const hasOutstandingTransactions =
    state.hasOutstandingSettlement ||
    state.hasOutstandingRtmObligation;

  return Object.freeze({
    totalTeamCount,
    completedTeamCount,
    incompleteTeamCount:
      totalTeamCount - completedTeamCount,
    allTeamsCompleted,
    stopNewPlayerActivation: allTeamsCompleted,
    readyForFinalReview:
      allTeamsCompleted && !hasOutstandingTransactions,
  });
}

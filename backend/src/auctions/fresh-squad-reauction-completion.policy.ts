import { ConflictException } from '@nestjs/common';

import {
  assertSquadCompletionAllowed,
  type SquadCompletionAction,
} from './shared-auction-squad-completion.policy.js';

import type {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

type VerifiedState = Awaited<
  ReturnType<typeof readLockedFreshSquadReauctionEligibility>
>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction squad completion rejected: ${reason}`,
  );
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0;
}

/**
 * Internal policy for verified, reconstructed Fresh Squad state.
 *
 * The caller must obtain state from the authoritative reader
 * under the same parent-locked transaction.
 *
 * This policy does not authorize owners, persist completion,
 * activate players, or enter final review.
 *
 * Additional mandatory composition rules remain fail-closed
 * in the authoritative Fresh Squad eligibility reader.
 */
export function planVerifiedReauctionSquadDeclaration(
  state: VerifiedState,
  input: {
    auctionId: string;
    teamId: string;
  },
) {
  if (
    !state ||
    !input ||
    !validId(input.auctionId) ||
    !validId(input.teamId) ||
    state.auctionId !== input.auctionId ||
    !Array.isArray(state.trustedTeams) ||
    state.trustedTeams.length < 2 ||
    state.totalTeamCount !== state.trustedTeams.length
  ) {
    reject('invalid verified team inventory');
  }

  const ids = new Set<string>();

  for (const team of state.trustedTeams) {
    if (
      !validId(team.teamId) ||
      ids.has(team.teamId) ||
      typeof team.completed !== 'boolean' ||
      !validCount(team.currentSquadSize) ||
      !validCount(team.currentOverseasPlayers) ||
      team.currentOverseasPlayers > team.currentSquadSize
    ) {
      reject('invalid reconstructed team');
    }

    ids.add(team.teamId);
  }

  const completedBefore = state.trustedTeams.filter(
    team => team.completed,
  ).length;

  if (completedBefore !== state.completedTeamCount) {
    reject('inconsistent completion count');
  }

  const team = state.trustedTeams.find(
    candidate => candidate.teamId === input.teamId,
  );

  if (!team) {
    reject('unknown participating team');
  }

  const active = state.activeState;

  if (
    active !== null &&
    (
      !active ||
      active.auctionId !== input.auctionId ||
      !validId(active.roundId) ||
      !validId(active.liveAttemptId) ||
      !validId(active.auctionPlayerId) ||
      typeof active.expired !== 'boolean' ||
      (
        active.leadingTeamId !== null &&
        (
          !validId(active.leadingTeamId) ||
          !ids.has(active.leadingTeamId)
        )
      ) ||
      (
        (active.leadingTeamId === null) !==
        (active.highestBid === null)
      )
    )
  ) {
    reject('invalid outstanding reauction state');
  }

  const overseasLimit = state.rules.maximumOverseasPlayers;

  const action: SquadCompletionAction = 'DECLARE';

  assertSquadCompletionAllowed({
    squadSize: team.currentSquadSize,
    minimumSquadSize: state.rules.minimumSquadSize,
    maximumSquadSize: state.rules.maximumSquadSize,
    mandatoryCompositionSatisfied:
      overseasLimit === null ||
      (
        validCount(overseasLimit) &&
        team.currentOverseasPlayers <= overseasLimit
      ),
    hasUnresolvedLeadingBid:
      active !== null &&
      active.leadingTeamId === input.teamId,
    hasUnresolvedRtmObligation: false,
    alreadyCompleted: team.completed,
  }, action);

  const completedAfter = completedBefore + 1;

  return Object.freeze({
    auctionId: input.auctionId,
    teamId: input.teamId,
    action,
    squadSize: team.currentSquadSize,
    overseasPlayers: team.currentOverseasPlayers,
    remainingPurse: team.remainingPurse,
    completedBefore,
    completedAfter,
    totalTeams: state.trustedTeams.length,
    allTeamsCompleted:
      completedAfter === state.trustedTeams.length,
    hasOutstandingSettlement: active !== null,
    allowNewPlayerActivation:
      completedAfter !== state.trustedTeams.length,
  });
}

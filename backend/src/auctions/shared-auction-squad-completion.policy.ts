import { ConflictException } from '@nestjs/common';

export interface SquadCompletionState {
  readonly squadSize: number;
  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number | null;
  readonly mandatoryCompositionSatisfied: boolean;
  readonly hasUnresolvedLeadingBid: boolean;
  readonly hasUnresolvedRtmObligation: boolean;
  readonly alreadyCompleted: boolean;
}

export type SquadCompletionAction =
  | 'DECLARE'
  | 'AUTO_MAXIMUM';

function reject(message: string): never {
  throw new ConflictException(message);
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Internal eligibility policy only.
 *
 * The caller must derive every field from trusted,
 * transactionally consistent persisted state.
 *
 * This policy does not authorize an owner,
 * persist completion or change auction state.
 */
export function assertSquadCompletionAllowed(
  state: SquadCompletionState,
  action: SquadCompletionAction,
): void {
  if (
    action !== 'DECLARE' &&
    action !== 'AUTO_MAXIMUM'
  ) {
    reject('Unsupported squad completion action.');
  }

  if (
    !state ||
    !validCount(state.squadSize) ||
    !validCount(state.minimumSquadSize) ||
    (
      state.maximumSquadSize !== null &&
      (
        !validCount(state.maximumSquadSize) ||
        state.maximumSquadSize < state.minimumSquadSize ||
        state.squadSize > state.maximumSquadSize
      )
    ) ||
    typeof state.mandatoryCompositionSatisfied !== 'boolean' ||
    typeof state.hasUnresolvedLeadingBid !== 'boolean' ||
    typeof state.hasUnresolvedRtmObligation !== 'boolean' ||
    typeof state.alreadyCompleted !== 'boolean'
  ) {
    reject('Invalid squad completion state.');
  }

  if (state.alreadyCompleted) {
    reject('Squad is already completed.');
  }

  if (state.squadSize < state.minimumSquadSize) {
    reject('Minimum squad size is not satisfied.');
  }

  if (!state.mandatoryCompositionSatisfied) {
    reject('Mandatory squad composition is not satisfied.');
  }

  if (state.hasUnresolvedLeadingBid) {
    reject('Squad has an unresolved leading bid.');
  }

  if (state.hasUnresolvedRtmObligation) {
    reject('Squad has an unresolved RTM obligation.');
  }

  if (
    action === 'AUTO_MAXIMUM' &&
    (
      state.maximumSquadSize === null ||
      state.squadSize !== state.maximumSquadSize
    )
  ) {
    reject('Maximum squad size is not reached.');
  }
}

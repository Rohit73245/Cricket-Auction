import { ConflictException } from '@nestjs/common';

export interface PersistedSquadCompletion {
  readonly squadCompletedAt?: Date | null;
  readonly squadCompletionSource?: string | null;
}

export function isSquadCompleted(
  state: PersistedSquadCompletion | null | undefined,
): boolean {
  if (!state) {
    throw new ConflictException(
      'Missing persisted squad completion state.',
    );
  }

  if (
    state.squadCompletedAt === null &&
    state.squadCompletionSource === null
  ) {
    return false;
  }

  if (
    !(state.squadCompletedAt instanceof Date) ||
    !Number.isFinite(state.squadCompletedAt.getTime()) ||
    (
      state.squadCompletionSource !== 'DECLARE' &&
      state.squadCompletionSource !== 'AUTO_MAXIMUM'
    )
  ) {
    throw new ConflictException(
      'Invalid persisted squad completion state.',
    );
  }

  return true;
}

export function assertSquadCanAcquirePlayers(
  state: PersistedSquadCompletion | null | undefined,
): void {
  if (isSquadCompleted(state)) {
    throw new ConflictException(
      'Completed squad cannot acquire further players.',
    );
  }
}

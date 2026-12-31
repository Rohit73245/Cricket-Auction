import { ConflictException } from '@nestjs/common';

export const FRESH_SQUAD_BIDDING_MS = 15_000;
export const FRESH_SQUAD_PREPARATION_MS = 60_000;

type QueueMode = 'ALL_PLAYERS' | 'SET_WISE';

function validSet(value: number | null): value is number {
  return value !== null &&
    Number.isSafeInteger(value) &&
    value > 0;
}

function validateTime(value: Date): void {
  if (!(value instanceof Date) ||
      !Number.isFinite(value.getTime())) {
    throw new ConflictException('Invalid auction timestamp.');
  }
}

export function isFreshSquadTimerExpired(
  deadline: Date,
  now: Date,
): boolean {
  validateTime(deadline);
  validateTime(now);
  return deadline.getTime() <= now.getTime();
}

export function planFreshSquadQueueProgression(
  queueMode: QueueMode,
  currentSet: number | null,
  nextPlayer: {
    id: string;
    setNumber: number | null;
  } | null,
  now: Date,
) {
  validateTime(now);

  if (queueMode !== 'ALL_PLAYERS' &&
      queueMode !== 'SET_WISE') {
    throw new ConflictException('Invalid queue mode.');
  }

  if (queueMode === 'ALL_PLAYERS' &&
      currentSet !== null) {
    throw new ConflictException('Unexpected active set.');
  }

  if (queueMode === 'SET_WISE' &&
      !validSet(currentSet)) {
    throw new ConflictException('Invalid current set.');
  }

  if (!nextPlayer) {
    return Object.freeze({
      status: 'COMPLETED' as const,
      phase: 'FINISHED' as const,
      currentSetNumber: null,
      preparationEndsAt: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      livePlayerId: null,
    });
  }

  if (!nextPlayer.id ||
      typeof nextPlayer.id !== 'string') {
    throw new ConflictException('Invalid queued player.');
  }

  if (queueMode === 'ALL_PLAYERS' &&
      nextPlayer.setNumber !== null) {
    throw new ConflictException('Unexpected player set.');
  }

  if (queueMode === 'SET_WISE') {
    if (!validSet(nextPlayer.setNumber) ||
        nextPlayer.setNumber < currentSet!) {
      throw new ConflictException('Invalid next set.');
    }

    if (nextPlayer.setNumber > currentSet!) {
      return Object.freeze({
        status: 'ACTIVE' as const,
        phase: 'SET_PREPARATION' as const,
        currentSetNumber: nextPlayer.setNumber,
        preparationEndsAt: new Date(
          now.getTime() + FRESH_SQUAD_PREPARATION_MS,
        ),
        biddingStartedAt: null,
        biddingEndsAt: null,
        livePlayerId: null,
      });
    }
  }

  return Object.freeze({
    status: 'ACTIVE' as const,
    phase: 'BIDDING' as const,
    currentSetNumber: currentSet,
    preparationEndsAt: null,
    biddingStartedAt: new Date(now.getTime()),
    biddingEndsAt: new Date(
      now.getTime() + FRESH_SQUAD_BIDDING_MS,
    ),
    livePlayerId: nextPlayer.id,
  });
}

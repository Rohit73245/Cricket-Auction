import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

export interface PersistedAuctionPauseState {
  readonly status: string;
  readonly phase: string;
  readonly emergencyPausedAt: Date | null;
  readonly emergencyPauseRemainingMs: number | null;
  readonly emergencyPausePhase: string | null;
  readonly emergencyPausePlayerId: string | null;
  readonly preparationEndsAt: Date | null;
}

export interface PauseRecoveryLivePlayer {
  readonly id: string;
  readonly biddingEndsAt: Date | null;
}

function reject(): never {
  throw new ConflictException(
    'Invalid persisted emergency pause recovery state.',
  );
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isSafeInteger(value.getTime());
}

/**
 * Read-only projection of persisted emergency pause state.
 * The original deadline is historical while paused.
 * Never derive the frozen duration from the current clock.
 */
export function recoverAuctionEmergencyPause(
  auction: PersistedAuctionPauseState,
  livePlayers: readonly PauseRecoveryLivePlayer[],
  now: Date,
) {
  if (!validDate(now)) reject();

  const pausedAt = auction.emergencyPausedAt;
  const remainingMs = auction.emergencyPauseRemainingMs;
  const phase = auction.emergencyPausePhase;
  const playerId = auction.emergencyPausePlayerId;

  if (
    pausedAt === null &&
    remainingMs === null &&
    phase === null &&
    playerId === null
  ) {
    // Preserve compatibility with legacy pause records.
    return null;
  }

  if (
    auction.status !== 'PAUSED' ||
    !validDate(pausedAt) ||
    pausedAt.getTime() > now.getTime() ||
    typeof remainingMs !== 'number' ||
    !Number.isSafeInteger(remainingMs) ||
    remainingMs <= 0 ||
    phase !== auction.phase
  ) {
    reject();
  }

  let deadline: Date | null;

  if (phase === 'BIDDING') {
    if (
      remainingMs > FRESH_SQUAD_BIDDING_MS ||
      typeof playerId !== 'string' ||
      playerId.length === 0 ||
      livePlayers.length !== 1 ||
      livePlayers[0].id !== playerId ||
      auction.preparationEndsAt !== null
    ) {
      reject();
    }

    deadline = livePlayers[0].biddingEndsAt;
  } else if (phase === 'SET_PREPARATION') {
    if (
      remainingMs > 60000 ||
      playerId !== null ||
      livePlayers.length !== 0
    ) {
      reject();
    }

    deadline = auction.preparationEndsAt;
  } else {
    reject();
  }

  if (
    !validDate(deadline) ||
    deadline.getTime() - pausedAt.getTime() !== remainingMs
  ) {
    reject();
  }

  return Object.freeze({
    status: 'PAUSED' as const,
    phase,
    livePlayerId: playerId,
    emergencyPausedAt: pausedAt.toISOString(),
    remainingMs,
    biddingEndsAt: null,
    preparationEndsAt: null,
  });
}

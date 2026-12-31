import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

import {
  captureAuctionPauseRemainingMs,
  restoreAuctionPauseDeadline,
} from './shared-auction-pause.policy.js';

import {
  recoverAuctionEmergencyPause,
  type PersistedAuctionPauseState,
} from './shared-auction-pause-recovery.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type LiveAttempt = Readonly<{
  id: string;
  auctionId: string;
  roundId: string;
  auctionPlayerId: string;
  status: string;
  biddingStartedAt: Date | null;
  biddingEndsAt: Date | null;
  completedAt: Date | null;
  teamId: string | null;
  soldPrice: string | null;
}>;

type PauseInput = Readonly<{
  auctionId: string;
  roundId: string;
  roundStatus: string;
  originalLivePlayerCount: number;
  auction: PersistedAuctionPauseState;
  attempts: readonly LiveAttempt[];
  now: Date;
}>;

function reject(reason: string): never {
  throw new ConflictException(
    `Reauction emergency pause rejected: ${reason}`,
  );
}

function time(value: Date | null): number {
  if (
    !(value instanceof Date) ||
    !Number.isSafeInteger(value.getTime())
  ) {
    reject('invalid timestamp');
  }

  return value.getTime();
}

function readAttempt(input: PauseInput) {
  const now = time(input.now);

  if (
    !UUID.test(input.auctionId) ||
    !UUID.test(input.roundId) ||
    input.roundStatus !== 'ACTIVE' ||
    input.originalLivePlayerCount !== 0 ||
    input.auction.phase !== 'BIDDING' ||
    input.auction.preparationEndsAt !== null ||
    input.attempts.length !== 1
  ) {
    reject('invalid active reauction context');
  }

  const attempt = input.attempts[0];

  if (
    !UUID.test(attempt.id) ||
    !UUID.test(attempt.auctionPlayerId) ||
    attempt.auctionId !== input.auctionId ||
    attempt.roundId !== input.roundId ||
    attempt.status !== 'LIVE' ||
    attempt.completedAt !== null ||
    attempt.teamId !== null ||
    attempt.soldPrice !== null
  ) {
    reject('invalid live attempt');
  }

  const started = time(attempt.biddingStartedAt);
  const deadline = time(attempt.biddingEndsAt);

  if (
    started > now ||
    deadline <= started ||
    deadline - now > FRESH_SQUAD_BIDDING_MS
  ) {
    reject('invalid live attempt chronology');
  }

  return {
    attempt,
    deadline: new Date(deadline),
  };
}

/**
 * Pure planning policy.
 *
 * Caller must independently verify the authoritative
 * round, inventory, bid history and financial state.
 *
 * The parent pause player reference remains the original
 * AuctionPlayer identity. The active attempt is verified
 * separately against the locked round.
 *
 * No authorization or database mutation occurs here.
 */
export function planFreshSquadReauctionPause(
  input: PauseInput,
) {
  const { attempt, deadline } = readAttempt(input);

  if (
    input.auction.status !== 'ACTIVE' ||
    input.auction.emergencyPausedAt !== null ||
    input.auction.emergencyPauseRemainingMs !== null ||
    input.auction.emergencyPausePhase !== null ||
    input.auction.emergencyPausePlayerId !== null
  ) {
    reject('auction is not in an unpaused active state');
  }

  const remainingMs = captureAuctionPauseRemainingMs(
    deadline,
    input.now,
  );

  if (remainingMs > FRESH_SQUAD_BIDDING_MS) {
    reject('remaining duration exceeds fifteen seconds');
  }

  return Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: attempt.id,
    auctionPlayerId: attempt.auctionPlayerId,
    status: 'PAUSED' as const,
    phase: 'BIDDING' as const,
    emergencyPausedAt: input.now.toISOString(),
    emergencyPauseRemainingMs: remainingMs,
    emergencyPausePhase: 'BIDDING' as const,
    emergencyPausePlayerId: attempt.auctionPlayerId,
    remainingMs,
    historicalDeadline: deadline.toISOString(),
    biddingEndsAt: null,
  });
}

export function recoverFreshSquadReauctionPause(
  input: PauseInput,
) {
  const { attempt, deadline } = readAttempt(input);

  if (
    input.auction.status !== 'PAUSED' ||
    input.auction.emergencyPausedAt === null ||
    time(input.auction.emergencyPausedAt) <
      time(attempt.biddingStartedAt)
  ) {
    reject('invalid persisted pause chronology');
  }

  const recovered = recoverAuctionEmergencyPause(
    input.auction,
    [{
      id: attempt.auctionPlayerId,
      biddingEndsAt: deadline,
    }],
    input.now,
  );

  if (
    recovered === null ||
    recovered.phase !== 'BIDDING' ||
    recovered.livePlayerId !== attempt.auctionPlayerId
  ) {
    reject('missing or inconsistent emergency pause');
  }

  return Object.freeze({
    ...recovered,
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: attempt.id,
    auctionPlayerId: attempt.auctionPlayerId,
    historicalDeadline: deadline.toISOString(),
  });
}

export function planFreshSquadReauctionResume(
  input: PauseInput,
) {
  const recovered = recoverFreshSquadReauctionPause(input);

  const restored = restoreAuctionPauseDeadline(
    recovered.remainingMs,
    input.now,
  );

  return Object.freeze({
    auctionId: recovered.auctionId,
    roundId: recovered.roundId,
    attemptId: recovered.attemptId,
    auctionPlayerId: recovered.auctionPlayerId,
    status: 'ACTIVE' as const,
    phase: 'BIDDING' as const,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    remainingMs: recovered.remainingMs,
    historicalDeadline: recovered.historicalDeadline,
    biddingEndsAt: restored.toISOString(),
  });
}

import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

type Original = Readonly<{
  auctionPlayerId: string;
  status: 'SOLD' | 'UNSOLD';
  basePrice: string;
}>;

type Attempt = Readonly<{
  id: string;
  auctionId: string;
  roundId: string;
  auctionPlayerId: string;
  queueOrder: number;
  status: 'QUEUED' | 'LIVE' | 'SOLD' |
    'UNSOLD' | 'NOT_AUCTIONED';
  basePrice: string;
  soldPrice: string | null;
  teamId: string | null;
  biddingStartedAt: Date | null;
  biddingEndsAt: Date | null;
  completedAt: Date | null;
}>;

type Input = Readonly<{
  auctionId: string;
  expectedRoundId: string;
  round: Readonly<{
    id: string;
    auctionId: string;
    status: string;
    createdAt: Date;
    finalizedAt: Date | null;
    startedAt: Date | null;
    completedAt: Date | null;
  }>;
  attempts: readonly Attempt[];
  originalResults: readonly Original[];
  previouslyPurchasedPlayerIds: readonly string[];
  teamIds: readonly string[];
  now: Date;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(
    `Active reauction rejected: ${reason}`,
  );
}

function time(value: Date | null): number {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    reject('invalid timestamp');
  }

  return value.getTime();
}

function uniqueIds(
  values: readonly string[],
): Set<string> {
  const result = new Set<string>();

  for (const value of values) {
    if (!UUID.test(value) || result.has(value)) {
      reject('invalid or duplicate identity');
    }

    result.add(value);
  }

  return result;
}

/**
 * Pure active queue validation.
 *
 * The caller must independently verify the original
 * inventory, completed round history, attempt bids,
 * financial accounting and parent auction state.
 *
 * An expired LIVE timer is valid for settlement.
 * This policy never authorizes a bid or writes data.
 */
export function verifyFreshSquadActiveReauction(
  input: Input,
) {
  const now = time(input.now);
  const round = input.round;

  if (
    !UUID.test(input.auctionId) ||
    !UUID.test(input.expectedRoundId) ||
    round.id !== input.expectedRoundId ||
    round.auctionId !== input.auctionId ||
    round.status !== 'ACTIVE' ||
    round.completedAt !== null
  ) {
    reject('invalid active round identity or status');
  }

  const created = time(round.createdAt);
  const finalized = time(round.finalizedAt);
  const started = time(round.startedAt);

  if (
    created > finalized ||
    finalized > started ||
    started > now
  ) {
    reject('invalid round chronology');
  }

  const teams = uniqueIds(input.teamIds);

  if (teams.size < 2) {
    reject('insufficient teams');
  }

  const purchased = uniqueIds(
    input.previouslyPurchasedPlayerIds,
  );

  const originals = new Map<string, Original>();

  for (const original of input.originalResults) {
    if (
      !UUID.test(original.auctionPlayerId) ||
      originals.has(original.auctionPlayerId) ||
      (
        original.status !== 'SOLD' &&
        original.status !== 'UNSOLD'
      ) ||
      exactAuctionMoney(original.basePrice) <= 0n
    ) {
      reject('invalid original inventory');
    }

    originals.set(original.auctionPlayerId, original);
  }

  for (const id of purchased) {
    if (originals.get(id)?.status !== 'UNSOLD') {
      reject('invalid historical purchase identity');
    }
  }

  const queue = [...input.attempts].sort(
    (a, b) => a.queueOrder - b.queueOrder,
  );

  if (queue.length === 0) {
    reject('empty active queue');
  }

  const attemptIds = new Set<string>();
  const playerIds = new Set<string>();

  let live: Attempt | undefined;
  let previousEnd = started;
  let settledCount = 0;
  let queuedCount = 0;

  for (let index = 0; index < queue.length; index++) {
    const attempt = queue[index];
    const original = originals.get(
      attempt.auctionPlayerId,
    );

    if (
      !UUID.test(attempt.id) ||
      attemptIds.has(attempt.id) ||
      playerIds.has(attempt.auctionPlayerId) ||
      attempt.auctionId !== input.auctionId ||
      attempt.roundId !== round.id ||
      attempt.queueOrder !== index + 1 ||
      !original ||
      original.status !== 'UNSOLD' ||
      purchased.has(attempt.auctionPlayerId) ||
      attempt.basePrice !== original.basePrice
    ) {
      reject('invalid active attempt identity or queue');
    }

    attemptIds.add(attempt.id);
    playerIds.add(attempt.auctionPlayerId);

    if (attempt.status === 'QUEUED') {
      if (
        !live ||
        attempt.teamId !== null ||
        attempt.soldPrice !== null ||
        attempt.biddingStartedAt !== null ||
        attempt.biddingEndsAt !== null ||
        attempt.completedAt !== null
      ) {
        reject('invalid queued attempt');
      }

      queuedCount++;
      continue;
    }

    if (live) {
      reject('unexpected attempt after live player');
    }

    const attemptStart = time(
      attempt.biddingStartedAt,
    );

    const attemptEnd = time(
      attempt.biddingEndsAt,
    );

    if (
      attemptStart < previousEnd ||
      attemptStart > now ||
      attemptEnd <= attemptStart ||
      attemptEnd - now > FRESH_SQUAD_BIDDING_MS ||
      (
        index === 0 &&
        attemptStart !== started
      )
    ) {
      reject('invalid attempt chronology');
    }

    if (attempt.status === 'LIVE') {
      if (
        attempt.completedAt !== null ||
        attempt.teamId !== null ||
        attempt.soldPrice !== null
      ) {
        reject('live attempt contains settlement data');
      }

      live = attempt;
      continue;
    }

    if (
      attempt.status !== 'SOLD' &&
      attempt.status !== 'UNSOLD'
    ) {
      reject('invalid active round attempt status');
    }

    const completed = time(attempt.completedAt);

    if (
      completed < attemptEnd ||
      completed > now
    ) {
      reject('invalid settlement chronology');
    }

    if (attempt.status === 'SOLD') {
      if (
        attempt.teamId === null ||
        !teams.has(attempt.teamId) ||
        attempt.soldPrice === null ||
        exactAuctionMoney(attempt.soldPrice) <
          exactAuctionMoney(attempt.basePrice)
      ) {
        reject('invalid settled sale');
      }
    } else if (
      attempt.teamId !== null ||
      attempt.soldPrice !== null
    ) {
      reject('unsold attempt contains sale data');
    }

    settledCount++;
    previousEnd = completed;
  }

  if (!live) {
    reject('missing live attempt');
  }

  const deadline = time(live.biddingEndsAt);

  return Object.freeze({
    auctionId: input.auctionId,
    roundId: round.id,
    liveAttemptId: live.id,
    auctionPlayerId: live.auctionPlayerId,
    basePrice: live.basePrice,
    queueOrder: live.queueOrder,
    biddingStartedAtMs: time(live.biddingStartedAt),
    biddingEndsAtMs: deadline,
    expired: deadline <= now,
    settledCount,
    queuedCount,
    attemptCount: queue.length,
  });
}

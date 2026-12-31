import { ConflictException } from '@nestjs/common';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  recoverFreshSquadExhaustion,
} from './fresh-squad-exhaustion-recovery.js';

const BATCH_SIZE = 25;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    UUID.test(value)
  );
}

/**
 * Bounded internal recovery scan.
 *
 * All authoritative state is re-read under the parent lock
 * by recoverFreshSquadExhaustion.
 *
 * This processor does not authorize reauction or closure.
 */
export async function processFreshSquadExhaustionBatch(
  prisma: Pick<PrismaClient, 'auction' | '$transaction'>,
  after?: string,
) {
  if (after !== undefined && !validId(after)) {
    throw new ConflictException(
      'Invalid exhaustion recovery cursor.',
    );
  }

  const candidates = await prisma.auction.findMany({
    where: {
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
      status: 'ACTIVE',
      phase: 'BIDDING',
      queueFinalizedAt: { not: null },
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
      ...(after ? { id: { gt: after } } : {}),
    },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: BATCH_SIZE,
  });

  if (candidates.length > BATCH_SIZE) {
    throw new ConflictException(
      'Invalid exhaustion recovery batch.',
    );
  }

  let previousId = after ?? '';

  for (const candidate of candidates) {
    if (
      !validId(candidate.id) ||
      candidate.id <= previousId
    ) {
      throw new ConflictException(
        'Invalid exhaustion recovery candidate.',
      );
    }

    previousId = candidate.id;
  }

  const outcomes = [];

  for (const candidate of candidates) {
    try {
      const result = await recoverFreshSquadExhaustion(
        prisma,
        candidate.id,
      );

      if (result.auctionId !== candidate.id) {
        throw new ConflictException(
          'Invalid exhaustion recovery result.',
        );
      }

      outcomes.push(Object.freeze(result));
    } catch {
      outcomes.push(Object.freeze({
        kind: 'FAILED' as const,
        auctionId: candidate.id,
      }));
    }
  }

  return Object.freeze({
    scannedCount: candidates.length,
    outcomes: Object.freeze(outcomes),
    nextCursor:
      candidates.length === BATCH_SIZE
        ? candidates[candidates.length - 1].id
        : null,
  });
}

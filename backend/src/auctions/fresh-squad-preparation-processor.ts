import { ConflictException } from '@nestjs/common';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  processFreshSquadPreparationTimer,
} from './fresh-squad-preparation-timer.js';

const BATCH_SIZE = 25;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface PreparationScanCursor {
  readonly auctionId: string;
}

/**
 * Internal bounded preparation scan.
 * No scheduler registration or WebSocket delivery.
 * Each mutation is independently parent-locked by
 * the existing preparation transaction adapter.
 */
export async function processExpiredFreshSquadPreparations(
  prisma: Pick<PrismaClient, 'auction' | '$transaction'>,
  after?: PreparationScanCursor,
) {
  if (
    after !== undefined &&
    (
      !after ||
      typeof after.auctionId !== 'string' ||
      !UUID.test(after.auctionId)
    )
  ) {
    throw new ConflictException(
      'Invalid preparation scan cursor.',
    );
  }

  const now = new Date();

  const candidates = await prisma.auction.findMany({
    where: {
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      queueMode: 'SET_WISE',
      configurationLockedAt: { not: null },
      queueFinalizedAt: { not: null },
      datasetId: { not: null },
      rulebookId: { not: null },
      preparationEndsAt: { lte: now },
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
      ...(after
        ? { id: { gt: after.auctionId } }
        : {}),
    },
    select: {
      id: true,
      preparationEndsAt: true,
    },
    orderBy: { id: 'asc' },
    take: BATCH_SIZE,
  });

  if (candidates.length > BATCH_SIZE) {
    throw new ConflictException(
      'Preparation batch exceeded its limit.',
    );
  }

  let previous = after?.auctionId;

  for (const candidate of candidates) {
    if (
      typeof candidate.id !== 'string' ||
      !UUID.test(candidate.id) ||
      (previous !== undefined && candidate.id <= previous) ||
      !(candidate.preparationEndsAt instanceof Date) ||
      !Number.isFinite(candidate.preparationEndsAt.getTime()) ||
      candidate.preparationEndsAt.getTime() > now.getTime()
    ) {
      throw new ConflictException(
        'Invalid preparation scan candidate.',
      );
    }

    previous = candidate.id;
  }

  const outcomes: Array<Readonly<{
    auctionId: string;
    kind: 'PROCESSED' | 'UNCHANGED' | 'FAILED';
  }>> = [];

  for (const candidate of candidates) {
    try {
      const result =
        await processFreshSquadPreparationTimer(
          prisma,
          candidate.id,
        );

      outcomes.push(Object.freeze({
        auctionId: candidate.id,
        kind: result === null
          ? 'UNCHANGED' as const
          : 'PROCESSED' as const,
      }));
    } catch {
      outcomes.push(Object.freeze({
        auctionId: candidate.id,
        kind: 'FAILED' as const,
      }));
    }
  }

  const nextCursor =
    candidates.length === BATCH_SIZE && previous
      ? Object.freeze({ auctionId: previous })
      : null;

  return Object.freeze({
    scannedCount: candidates.length,
    outcomes: Object.freeze(outcomes),
    nextCursor,
  });
}

import { ConflictException } from '@nestjs/common';
import {
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';
import {
  closeOrRecoverExpiredFreshSquadAuction,
} from './shared-auction-closure-prisma.js';

export const FINAL_REVIEW_SCAN_LIMIT = 25;

export interface FinalReviewScanCursor {
  readonly auctionId: string;
  readonly finalReviewEndsAt: string;
}

export type FinalReviewProcessingOutcome =
  | {
      readonly auctionId: string;
      readonly kind: 'CLOSED' | 'ALREADY_COMPLETED';
    }
  | {
      readonly auctionId: string;
      readonly kind: 'DEFERRED' | 'REJECTED' | 'FAILED';
      readonly error: unknown;
    };

function isTransientConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }

  if (error.code === 'P2034') {
    return true;
  }

  if (error.code !== 'P2010') {
    return false;
  }

  const nestedCode = (
    error.meta?.driverAdapterError as {
      cause?: { originalCode?: string };
    } | undefined
  )?.cause?.originalCode;

  const transient = (code: unknown) =>
    code === '55P03' ||
    code === '40001' ||
    code === '40P01';

  return transient(error.meta?.code) ||
    transient(nestedCode);
}

/**
 * Trusted internal processor for expired official
 * Fresh Squad final-review windows.
 *
 * Candidate selection is advisory. Actual closure eligibility
 * and persisted integrity are rechecked under the existing
 * serializable parent-locked transaction.
 *
 * Intentionally not registered in any active scheduler.
 */
export async function processExpiredFreshSquadFinalReviews(
  prisma: Pick<PrismaClient, 'auction' | '$transaction'>,
  after?: FinalReviewScanCursor,
) {
  const now = new Date();

  let cursorDate: Date | undefined;

  if (after !== undefined) {
    if (
      !after ||
      !isValidUserId(after.auctionId) ||
      typeof after.finalReviewEndsAt !== 'string'
    ) {
      throw new ConflictException(
        'Invalid internal final review scan cursor.',
      );
    }

    cursorDate = new Date(after.finalReviewEndsAt);

    if (
      !Number.isFinite(cursorDate.getTime()) ||
      cursorDate.toISOString() !== after.finalReviewEndsAt
    ) {
      throw new ConflictException(
        'Invalid internal final review cursor timestamp.',
      );
    }
  }

  const candidates = await prisma.auction.findMany({
    where: {
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      hostUserId: { not: null },
      datasetId: { not: null },
      rulebookId: { not: null },
      leagueRulesId: null,
      queueMode: {
        in: ['ALL_PLAYERS', 'SET_WISE'],
      },
      configurationLockedAt: { not: null },
      queueFinalizedAt: { not: null },
      finalReviewStartedAt: { not: null },
      finalReviewEndsAt: { lte: now },
      currentSetNumber: null,
      preparationEndsAt: null,
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      ...(after && cursorDate ? {
        OR: [
          {
            finalReviewEndsAt: {
              gt: cursorDate,
            },
          },
          {
            finalReviewEndsAt: cursorDate,
            id: {
              gt: after.auctionId.toLowerCase(),
            },
          },
        ],
      } : {}),
    },
    select: {
      id: true,
      finalReviewEndsAt: true,
    },
    orderBy: [
      { finalReviewEndsAt: 'asc' },
      { id: 'asc' },
    ],
    take: FINAL_REVIEW_SCAN_LIMIT,
  });

  const seen = new Set<string>();

  for (const row of candidates) {
    if (
      !isValidUserId(row.id) ||
      seen.has(row.id) ||
      !(row.finalReviewEndsAt instanceof Date) ||
      !Number.isFinite(row.finalReviewEndsAt.getTime()) ||
      row.finalReviewEndsAt.getTime() > now.getTime()
    ) {
      throw new ConflictException(
        'Invalid automatic closure candidate selection.',
      );
    }

    seen.add(row.id);
  }

  if (candidates.length > FINAL_REVIEW_SCAN_LIMIT) {
    throw new ConflictException(
      'Automatic closure scan limit exceeded.',
    );
  }

  const outcomes: FinalReviewProcessingOutcome[] = [];

  for (const row of candidates) {
    try {
      const result =
        await closeOrRecoverExpiredFreshSquadAuction(
          prisma,
          row.id,
        );

      outcomes.push(Object.freeze({
        auctionId: row.id,
        kind: result.kind,
      }));
    } catch (error) {
      outcomes.push(Object.freeze({
        auctionId: row.id,
        kind: isTransientConflict(error)
          ? 'DEFERRED' as const
          : error instanceof ConflictException
            ? 'REJECTED' as const
            : 'FAILED' as const,
        error,
      }));
    }
  }

  // Keyset continuation permits later candidates to be reached
  // even when an earlier auction repeatedly fails closure.
  // The future scheduler must consume this cursor and begin
  // a fresh scan after reaching the end.
  const last = candidates[candidates.length - 1];

  const nextCursor =
    candidates.length === FINAL_REVIEW_SCAN_LIMIT &&
    last?.finalReviewEndsAt
      ? Object.freeze({
          auctionId: last.id,
          finalReviewEndsAt:
            last.finalReviewEndsAt.toISOString(),
        })
      : null;

  return Object.freeze({
    scannedCount: candidates.length,
    outcomes: Object.freeze(outcomes),
    nextCursor,
  });
}

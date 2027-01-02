import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import type { SharedAuctionRules } from './shared-auction-rules.js';

import {
  loadExistingLeagueLiveRtmOrigin,
} from './existing-league-retention-rtm-origin.js';

import {
  loadFullyCustomisedLiveRtmContext,
} from './custom-retention-rtm-origin.js';

import {
  validateCustomRetentionRtmPurchaseTransaction,
} from './custom-retention-rtm-purchase.js';

import {
  advanceStoredRtmDecision,
  serverClock,
} from './custom-retention-rtm-store.js';

import type {
  LoadedLiveRtmOrigin,
} from './custom-retention-rtm-live-authority.js';

import {
  settleResolvedRtmDecision,
  type RtmSettlementContinuation,
  type SettledRtmPurchase,
} from './custom-retention-rtm-settlement.js';

import type { RtmDecisionState } from './custom-retention-rtm-decision.js';

const DEFAULT_BATCH_LIMIT = 10;
const MAX_BATCH_LIMIT = 50;

export type RtmExpiryOutcome =
  | Readonly<{
      kind: 'SKIPPED';
      auctionId: string;
      auctionPlayerId: string;
      reason:
        | 'NOT_ACTIVE_BIDDING'
        | 'PAUSED'
        | 'NOT_EXPIRED'
        | 'ALREADY_RESOLVED';
    }>
  | Readonly<{
      kind: 'ADVANCED_TO_MATCH';
      decision: RtmDecisionState;
    }>
  | Readonly<{
      kind: 'SETTLED_EXPIRED';
      decision: RtmDecisionState;
      settlement: SettledRtmPurchase;
    }>;

export interface ProcessExpiredRtmOptions {
  readonly batchLimit?: number;
  readonly loadCustomRules?: (
    tx: Prisma.TransactionClient,
    auctionId: string,
  ) => Promise<SharedAuctionRules>;
  readonly afterSettlement: RtmSettlementContinuation;
  readonly afterCommit?: (
    outcome: RtmExpiryOutcome,
  ) => void | Promise<void>;
}

/**
 * Internal system-only expiry processor for a single RTM decision.
 *
 * Acquires the parent auction lock, checks `ACTIVE`/`BIDDING`/unpaused
 * status, verifies the deadline against PostgreSQL `clock_timestamp()`,
 * and atomically either:
 * - transitions `HIGHEST_BIDDER_FINAL_PRICE` -> `FORMER_TEAM_MATCH` at
 *   unchanged price (no purse deduction), or
 * - resolves `FORMER_TEAM_EXERCISE` / `FORMER_TEAM_MATCH` as
 *   `FORMER_TEAM_EXPIRED` and settles the player to the highest bidder.
 *
 * Never exposed as an unauthenticated HTTP endpoint.
 * Intentionally not registered with `@Cron` until the database activation
 * fence and pause/resume trigger are authorized and verified.
 */
export async function processSingleExpiredRtmDecision(
  tx: Prisma.TransactionClient,
  auctionId: string,
  auctionPlayerId: string,
  options: Pick<ProcessExpiredRtmOptions, 'loadCustomRules' | 'afterSettlement'>,
): Promise<RtmExpiryOutcome> {
  const locks = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (locks.length !== 1 || locks[0]?.id !== auctionId) {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'NOT_ACTIVE_BIDDING' as const,
    });
  }

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.format !== 'CUSTOM_RETENTION' ||
    (auction.mode !== 'EXISTING_LEAGUE' && auction.mode !== 'CUSTOM') ||
    auction.phase !== 'BIDDING' ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'NOT_ACTIVE_BIDDING' as const,
    });
  }

  if (
    auction.status === 'PAUSED' ||
    auction.emergencyPausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null
  ) {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'PAUSED' as const,
    });
  }

  if (auction.status !== 'ACTIVE') {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'NOT_ACTIVE_BIDDING' as const,
    });
  }

  assertSharedAuctionMutationAllowed(auction, 'BIDDING');

  const row = await tx.auctionCustomRetentionRtmDecision.findUnique({
    where: {
      auctionId_auctionPlayerId: {
        auctionId,
        auctionPlayerId,
      },
    },
  });

  if (!row || row.settledAt !== null || row.phase === 'RESOLVED') {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'ALREADY_RESOLVED' as const,
    });
  }

  const nowMs = await serverClock(tx);
  const deadlineMs = row.deadlineAtMs === null ? null : Number(row.deadlineAtMs);

  if (
    deadlineMs === null ||
    !Number.isSafeInteger(deadlineMs) ||
    nowMs < deadlineMs
  ) {
    return Object.freeze({
      kind: 'SKIPPED' as const,
      auctionId,
      auctionPlayerId,
      reason: 'NOT_EXPIRED' as const,
    });
  }

  let loaded: LoadedLiveRtmOrigin;

  if (auction.mode === 'EXISTING_LEAGUE') {
    const existing = await loadExistingLeagueLiveRtmOrigin(tx, auctionId);
    loaded = {
      auctionId,
      originDigest: existing.live.originDigest,
      slots: existing.slots,
      purchaseContext: existing.live.purchaseContext,
    };
  } else {
    if (!options.loadCustomRules) {
      throw new Error(
        'Verified custom live rule loader is required for CUSTOM RTM expiry.',
      );
    }

    const rules = await options.loadCustomRules(tx, auctionId);
    const custom = await loadFullyCustomisedLiveRtmContext(
      tx,
      auctionId,
      rules,
    );
    loaded = {
      auctionId,
      originDigest: custom.originDigest,
      slots: custom.origin.slots,
      purchaseContext: custom.purchaseContext,
    };
  }

  if (row.originDigest !== loaded.originDigest) {
    throw new Error('RTM expiry origin digest mismatch.');
  }

  const binding = Object.freeze({
    auctionId,
    auctionPlayerId,
    acceptedBidId: row.acceptedBidId,
    originDigest: row.originDigest,
  });

  const acceptedPrice = row.initialPrice.toFixed(2);
  const currentPrice = row.currentPrice.toFixed(2);

  const next = await advanceStoredRtmDecision(
    tx,
    binding,
    {
      kind: 'EXPIRE',
      expectedRevision: row.revision,
    },
    async () => {
      await validateCustomRetentionRtmPurchaseTransaction(
        tx,
        loaded.purchaseContext,
        {
          auctionId,
          auctionPlayerId,
          teamId: row.highestBidderTeamId,
          amount: currentPrice,
          acceptedBidId: binding.acceptedBidId,
          acceptedBidTeamId: row.highestBidderTeamId,
          acceptedBidPrice: acceptedPrice,
          purpose: 'ACCEPTED_PRICE',
        },
      );
    },
  );

  if (next.phase !== 'RESOLVED') {
    return Object.freeze({
      kind: 'ADVANCED_TO_MATCH' as const,
      decision: next,
    });
  }

  const settlement = await settleResolvedRtmDecision(
    tx,
    {
      auctionId,
      auctionPlayerId,
      acceptedBidId: binding.acceptedBidId,
      originDigest: binding.originDigest,
      decision: next,
    },
    options.afterSettlement,
  );

  return Object.freeze({
    kind: 'SETTLED_EXPIRED' as const,
    decision: next,
    settlement,
  });
}

/**
 * Bounded batch runner for expired RTM decision windows.
 * Each candidate runs in its own `Serializable` transaction with a
 * 3-second `lock_timeout`. Not registered with `@Cron` yet.
 */
export async function processExpiredRtmDecisions(
  prisma: Pick<PrismaClient, '$transaction' | 'auctionCustomRetentionRtmDecision'>,
  options: ProcessExpiredRtmOptions,
): Promise<readonly RtmExpiryOutcome[]> {
  const requested = options.batchLimit ?? DEFAULT_BATCH_LIMIT;
  const limit = Math.max(
    1,
    Math.min(MAX_BATCH_LIMIT, Math.trunc(requested)),
  );

  const candidates = await prisma.auctionCustomRetentionRtmDecision.findMany({
    where: {
      settledAt: null,
      phase: {
        in: [
          'FORMER_TEAM_EXERCISE',
          'HIGHEST_BIDDER_FINAL_PRICE',
          'FORMER_TEAM_MATCH',
        ],
      },
      auction: {
        format: 'CUSTOM_RETENTION',
        status: 'ACTIVE',
        phase: 'BIDDING',
        emergencyPausedAt: null,
      },
    },
    select: {
      auctionId: true,
      auctionPlayerId: true,
    },
    orderBy: [{ deadlineAtMs: 'asc' }, { auctionId: 'asc' }],
    take: limit,
  });

  const outcomes: RtmExpiryOutcome[] = [];

  for (const candidate of candidates) {
    const outcome = await prisma.$transaction(
      async tx => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        return processSingleExpiredRtmDecision(
          tx,
          candidate.auctionId,
          candidate.auctionPlayerId,
          options,
        );
      },
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    outcomes.push(outcome);

    // The transaction has committed before publishing its outcome.
    // A later candidate failure must not suppress this notification.
    await options.afterCommit?.(outcome);
  }

  return Object.freeze(outcomes);
}

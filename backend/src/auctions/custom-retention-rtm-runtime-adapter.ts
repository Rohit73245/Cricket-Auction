import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import type {
  SharedAuctionRules,
} from './shared-auction-rules.js';

import {
  loadExistingLeagueLiveRtmOrigin,
} from './existing-league-retention-rtm-origin.js';

import {
  loadFullyCustomisedLiveRtmContext,
} from './custom-retention-rtm-origin.js';

import {
  assertFullyCustomisedRulesHaveNoOverseasLimit,
} from './fully-customised-live-rules.js';

import {
  inspectLiveRtmEligibilityForOrigin,
  type LoadedLiveRtmOrigin,
} from './custom-retention-rtm-live-authority.js';

import type {
  CustomRetentionRtmEligibility,
} from './custom-retention-rtm-eligibility.js';

import {
  openStoredRtmDecision,
  type RtmStoreCommand,
} from './custom-retention-rtm-store.js';

import type {
  RtmDecisionState,
} from './custom-retention-rtm-decision.js';

import {
  advanceAuthorizedRtmDecisionForOrigin,
  type RtmSettlementContinuation,
  type SettledRtmPurchase,
} from './custom-retention-rtm-settlement.js';

import {
  processSingleExpiredRtmDecision,
  type RtmExpiryOutcome,
} from './custom-retention-rtm-expiry.js';

export type PostCommitEventCallback = () => void;

export interface PostCommitEventCollector {
  readonly enqueue: (emit: PostCommitEventCallback) => void;
  readonly flush: () => void;
  readonly discard: () => void;
  readonly pendingCount: () => number;
}

/**
 * Buffers realtime event callbacks during a database transaction so they
 * cannot be published before commit. Call `flush()` only after
 * `$transaction()` resolves, and `discard()` on any rollback/error.
 */
export function createPostCommitEventCollector(): PostCommitEventCollector {
  let callbacks: PostCommitEventCallback[] = [];
  let closed = false;

  return Object.freeze({
    enqueue(emit: PostCommitEventCallback): void {
      if (closed) {
        throw new Error('Cannot enqueue event after post-commit collector closed.');
      }
      if (typeof emit !== 'function') {
        throw new Error('Post-commit event callback must be a function.');
      }
      callbacks.push(emit);
    },
    flush(): void {
      if (closed) {
        throw new Error('Post-commit events already flushed or discarded.');
      }
      closed = true;
      const toRun = callbacks;
      callbacks = [];
      for (const emit of toRun) {
        emit();
      }
    },
    discard(): void {
      closed = true;
      callbacks = [];
    },
    pendingCount(): number {
      return callbacks.length;
    },
  });
}

export type RtmRealtimeEvent =
  | Readonly<{
      kind: 'RTM_OPENED';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
    }>
  | Readonly<{
      kind: 'RTM_UPDATED';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
    }>
  | Readonly<{
      kind: 'RTM_SETTLED';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
      settlement: SettledRtmPurchase;
    }>
  | Readonly<{
      kind: 'RTM_ADVANCED_TO_MATCH';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
    }>
  | Readonly<{
      kind: 'RTM_SETTLED_EXPIRED';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
      settlement: SettledRtmPurchase;
    }>;

export type RtmEventPublisher = (event: RtmRealtimeEvent) => void;

export type CustomLiveRuleLoader = (
  tx: Prisma.TransactionClient,
  auctionId: string,
) => Promise<SharedAuctionRules>;

export interface RtmRuntimeOriginOptions {
  readonly loadCustomRules?: CustomLiveRuleLoader;
}

export type RtmSettlementGateResult =
  | Readonly<{
      kind: 'BLOCKED_BY_OUTSTANDING_RTM';
      auctionId: string;
      auctionPlayerId: string;
      phase: string;
      revision: number;
    }>
  | Readonly<{
      kind: 'CONTINUE_ORDINARY_SETTLEMENT';
      auctionId: string;
      auctionPlayerId: string;
      reason:
        | 'NO_VALID_BID'
        | Extract<CustomRetentionRtmEligibility, { eligible: false }>['reason'];
      eligibility: CustomRetentionRtmEligibility | null;
    }>
  | Readonly<{
      kind: 'RTM_OPENED';
      auctionId: string;
      auctionPlayerId: string;
      decision: RtmDecisionState;
    }>;

function reject(reason: string): never {
  throw new Error(`RTM runtime adapter rejected: ${reason}`);
}

async function lockAuctionParent(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length !== 1 || rows[0]?.id !== auctionId) {
    reject('parent auction lock unavailable');
  }
}

/**
 * Runs an RTM runtime operation inside a `Serializable` transaction with
 * a 3-second `lock_timeout`. Realtime events are strictly withheld until
 * after the database transaction commits.
 */
export async function runAtomicRtmTransaction<T>(
  prisma: Pick<PrismaClient, '$transaction'>,
  work: (
    tx: Prisma.TransactionClient,
    enqueueEvent: (emit: PostCommitEventCallback) => void,
  ) => Promise<T>,
): Promise<T> {
  const collector = createPostCommitEventCollector();

  let result: T;
  try {
    result = await prisma.$transaction(
      async tx => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        return work(tx, collector.enqueue);
      },
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  } catch (error) {
    collector.discard();
    throw error;
  }

  collector.flush();
  return result;
}

/**
 * Shared origin loader for both Custom Retention modes (`EXISTING_LEAGUE`
 * and `CUSTOM`). Fails closed on invalid auction state, pause metadata,
 * missing custom live rule loader, or corrupted provenance.
 */
export async function loadLiveRtmOriginForAuction(
  tx: Prisma.TransactionClient,
  auctionId: string,
  options: RtmRuntimeOriginOptions = {},
): Promise<LoadedLiveRtmOrigin> {
  await lockAuctionParent(tx, auctionId);

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.format !== 'CUSTOM_RETENTION' ||
    (auction.mode !== 'EXISTING_LEAGUE' && auction.mode !== 'CUSTOM') ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null
  ) {
    reject('auction is not a finalized CUSTOM_RETENTION live room');
  }

  assertSharedAuctionMutationAllowed(auction, 'BIDDING');

  if (auction.mode === 'EXISTING_LEAGUE') {
    const existing = await loadExistingLeagueLiveRtmOrigin(tx, auctionId);
    return Object.freeze({
      auctionId,
      originDigest: existing.live.originDigest,
      slots: existing.slots,
      purchaseContext: existing.live.purchaseContext,
    });
  }

  if (!options.loadCustomRules) {
    reject('verified custom live rule loader required for CUSTOM mode');
  }

  const rules = await options.loadCustomRules(tx, auctionId);
  assertFullyCustomisedRulesHaveNoOverseasLimit(rules);

  const custom = await loadFullyCustomisedLiveRtmContext(
    tx,
    auctionId,
    rules,
  );

  return Object.freeze({
    auctionId,
    originDigest: custom.originDigest,
    slots: custom.origin.slots,
    purchaseContext: custom.purchaseContext,
  });
}

/**
 * Prevents ordinary settlement or queue progression whenever an outstanding
 * (pending or resolved-but-unsettled) RTM decision exists for the auction.
 */
export async function assertQueueProgressionAllowedForRtm(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<void> {
  const outstanding = await tx.auctionCustomRetentionRtmDecision.findFirst({
    where: {
      auctionId,
      settledAt: null,
    },
    select: {
      auctionPlayerId: true,
      phase: true,
      revision: true,
    },
  });

  if (outstanding) {
    reject(
      `outstanding RTM decision blocks queue progression (${outstanding.auctionPlayerId}, ${outstanding.phase}@${outstanding.revision})`,
    );
  }
}

export interface EvaluateSettlementOrOpenRtmDeps
  extends RtmRuntimeOriginOptions {
  readonly loadOrigin?: typeof loadLiveRtmOriginForAuction;
  readonly inspectEligibility?: typeof inspectLiveRtmEligibilityForOrigin;
  readonly openDecision?: typeof openStoredRtmDecision;
  readonly verifyOpen?: (
    tx: Prisma.TransactionClient,
    input: Readonly<{
      auctionId: string;
      auctionPlayerId: string;
      formerTeamId: string;
      highestBidderTeamId: string;
      highestBidPrice: string;
      acceptedBidId: string;
      originDigest: string;
    }>,
  ) => Promise<void>;
  readonly enqueueEvent: (emit: PostCommitEventCallback) => void;
  readonly publishEvent?: RtmEventPublisher;
}

/**
 * Application-level gate executed inside a parent-locked settlement
 * transaction BEFORE ordinary player settlement:
 *
 * - Blocks duplicate settlement when any outstanding RTM decision exists.
 * - Fails closed on corrupted authoritative provenance (error propagates
 *   and aborts the caller's transaction).
 * - Returns `CONTINUE_ORDINARY_SETTLEMENT` for unsold players or genuinely
 *   RTM-ineligible players.
 * - Opens a persisted RTM decision before ordinary settlement when eligible,
 *   and defers any realtime event until post-commit.
 *
 * Not wired into `AuctionsService`, controllers, schedulers, or WebSockets.
 */
export async function evaluateLiveSettlementOrOpenRtm(
  tx: Prisma.TransactionClient,
  input: Readonly<{
    auctionId: string;
    auctionPlayerId: string;
  }>,
  deps: EvaluateSettlementOrOpenRtmDeps,
): Promise<RtmSettlementGateResult> {
  const { auctionId, auctionPlayerId } = input;

  await lockAuctionParent(tx, auctionId);

  const existingOutstanding =
    await tx.auctionCustomRetentionRtmDecision.findFirst({
      where: {
        auctionId,
        settledAt: null,
      },
      select: {
        auctionPlayerId: true,
        phase: true,
        revision: true,
      },
    });

  if (existingOutstanding) {
    return Object.freeze({
      kind: 'BLOCKED_BY_OUTSTANDING_RTM' as const,
      auctionId,
      auctionPlayerId: existingOutstanding.auctionPlayerId,
      phase: existingOutstanding.phase,
      revision: existingOutstanding.revision,
    });
  }

  const loadOrigin = deps.loadOrigin ?? loadLiveRtmOriginForAuction;
  const loaded = await loadOrigin(tx, auctionId, {
    loadCustomRules: deps.loadCustomRules,
  });

  const highestBid = await tx.bid.findFirst({
    where: {
      auctionId,
      auctionPlayerId,
      status: 'VALID',
    },
    orderBy: [
      { amount: 'desc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    select: { id: true },
  });

  if (!highestBid) {
    return Object.freeze({
      kind: 'CONTINUE_ORDINARY_SETTLEMENT' as const,
      auctionId,
      auctionPlayerId,
      reason: 'NO_VALID_BID' as const,
      eligibility: null,
    });
  }

  const inspectEligibility =
    deps.inspectEligibility ?? inspectLiveRtmEligibilityForOrigin;

  const inspection = await inspectEligibility(
    tx,
    loaded,
    auctionPlayerId,
  );

  if (!inspection.eligibility.eligible || !inspection.opening) {
    if (inspection.eligibility.eligible) {
      reject('eligible RTM inspection missing opening payload');
    }

    return Object.freeze({
      kind: 'CONTINUE_ORDINARY_SETTLEMENT' as const,
      auctionId,
      auctionPlayerId,
      reason: inspection.eligibility.reason,
      eligibility: inspection.eligibility,
    });
  }

  const openDecision = deps.openDecision ?? openStoredRtmDecision;
  const opening = inspection.opening;

  const decision = await openDecision(
    tx,
    opening,
    async (lockedTx, verifiedInput) => {
      if (deps.verifyOpen) {
        await deps.verifyOpen(lockedTx, verifiedInput);
      }
    },
  );

  if (deps.publishEvent) {
    const publish = deps.publishEvent;
    deps.enqueueEvent(() => {
      publish(Object.freeze({
        kind: 'RTM_OPENED' as const,
        auctionId,
        auctionPlayerId,
        decision,
      }));
    });
  }

  return Object.freeze({
    kind: 'RTM_OPENED' as const,
    auctionId,
    auctionPlayerId,
    decision,
  });
}

export interface ExecuteRtmDecisionAdapterOptions
  extends RtmRuntimeOriginOptions {
  readonly afterSettlement: RtmSettlementContinuation;
  readonly enqueueEvent: (emit: PostCommitEventCallback) => void;
  readonly publishEvent?: RtmEventPublisher;
  readonly authorize?: typeof authorizeAuctionTransaction;
  readonly loadOrigin?: typeof loadLiveRtmOriginForAuction;
  readonly advanceDecision?: typeof advanceAuthorizedRtmDecisionForOrigin;
}

/**
 * Reusable transactional adapter for authorized RTM commands in both
 * Custom Retention modes (`EXISTING_LEAGUE` and `CUSTOM`).
 *
 * Acquires authorization locks in canonical order
 * (`User -> AuthSession -> Auction -> AuctionTeam`) BEFORE loading
 * live origin provenance. Settlement and queue continuation execute
 * atomically inside `tx`; realtime events are queued for post-commit
 * publication only.
 */
export async function executeRtmDecisionWithPostCommitEvents(
  tx: Prisma.TransactionClient,
  auth: AuthenticatedSession,
  auctionId: string,
  auctionPlayerId: string,
  command: RtmStoreCommand,
  options: ExecuteRtmDecisionAdapterOptions,
) {
  const authorize = options.authorize ?? authorizeAuctionTransaction;
  const loadOrigin = options.loadOrigin ?? loadLiveRtmOriginForAuction;
  const advanceDecision =
    options.advanceDecision ?? advanceAuthorizedRtmDecisionForOrigin;

  const authRequest = command.kind === 'EXPIRE'
    ? { auctionId, permission: 'CONTROL' as const }
    : {
        auctionId,
        teamId: command.actorTeamId,
        permission: 'BID' as const,
      };

  // Canonical lock order: User -> AuthSession -> Auction -> AuctionTeam
  // before loading provenance or reading RTM state.
  await authorize(tx, auth, authRequest);

  const loaded = await loadOrigin(tx, auctionId, {
    loadCustomRules: options.loadCustomRules,
  });

  const outcome = await advanceDecision(
    tx,
    auth,
    loaded,
    auctionPlayerId,
    command,
    options.afterSettlement,
  );

  if (options.publishEvent) {
    const publish = options.publishEvent;
    if (outcome.settlement) {
      const settlement = outcome.settlement;
      options.enqueueEvent(() => {
        publish(Object.freeze({
          kind: 'RTM_SETTLED' as const,
          auctionId,
          auctionPlayerId,
          decision: outcome.decision,
          settlement,
        }));
      });
    } else {
      options.enqueueEvent(() => {
        publish(Object.freeze({
          kind: 'RTM_UPDATED' as const,
          auctionId,
          auctionPlayerId,
          decision: outcome.decision,
        }));
      });
    }
  }

  return outcome;
}

export interface ProcessExpiredRtmAdapterOptions
  extends RtmRuntimeOriginOptions {
  readonly afterSettlement: RtmSettlementContinuation;
  readonly enqueueEvent: (emit: PostCommitEventCallback) => void;
  readonly publishEvent?: RtmEventPublisher;
  readonly processExpired?: typeof processSingleExpiredRtmDecision;
}

/**
 * Delegates directly to the existing system-only expiry processor and
 * queues any realtime event strictly for post-commit publication.
 */
export async function processExpiredRtmWithPostCommitEvents(
  tx: Prisma.TransactionClient,
  auctionId: string,
  auctionPlayerId: string,
  options: ProcessExpiredRtmAdapterOptions,
): Promise<RtmExpiryOutcome> {
  const processExpired =
    options.processExpired ?? processSingleExpiredRtmDecision;

  const outcome = await processExpired(tx, auctionId, auctionPlayerId, {
    loadCustomRules: options.loadCustomRules,
    afterSettlement: options.afterSettlement,
  });

  if (options.publishEvent) {
    const publish = options.publishEvent;
    if (outcome.kind === 'ADVANCED_TO_MATCH') {
      options.enqueueEvent(() => {
        publish(Object.freeze({
          kind: 'RTM_ADVANCED_TO_MATCH' as const,
          auctionId,
          auctionPlayerId,
          decision: outcome.decision,
        }));
      });
    } else if (outcome.kind === 'SETTLED_EXPIRED') {
      options.enqueueEvent(() => {
        publish(Object.freeze({
          kind: 'RTM_SETTLED_EXPIRED' as const,
          auctionId,
          auctionPlayerId,
          decision: outcome.decision,
          settlement: outcome.settlement,
        }));
      });
    }
  }

  return outcome;
}

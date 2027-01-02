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
  loadExistingLeagueLiveRtmOrigin,
} from './existing-league-retention-rtm-origin.js';

import {
  inspectExistingLeagueLiveRtmEligibility,
  inspectLiveRtmEligibilityForOrigin,
  type LoadedLiveRtmOrigin,
} from './custom-retention-rtm-live-authority.js';

import {
  advanceStoredRtmDecision,
  readDatabaseUtcTimestamp,
  type RtmStoreCommand,
} from './custom-retention-rtm-store.js';

import type {
  RtmDecisionState,
} from './custom-retention-rtm-decision.js';

import {
  validateCustomRetentionRtmPurchaseTransaction,
} from './custom-retention-rtm-purchase.js';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

function reject(reason: string): never {
  throw new Error(`RTM decision transaction rejected: ${reason}`);
}

export interface SettledRtmPurchase {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly winningTeamId: string;
  readonly price: string;
  readonly decision: RtmDecisionState;
}

/**
 * Internal shared-engine continuation.
 *
 * It must complete squad lifecycle and queue progression using the
 * same transaction. It must not publish realtime events before commit.
 */
export type RtmSettlementContinuation = (
  tx: Prisma.TransactionClient,
  result: SettledRtmPurchase,
) => Promise<void>;

/**
 * Shared atomic financial settlement for a RESOLVED RTM decision.
 *
 * Caller must hold the parent auction lock and have already verified
 * authorization and live origin provenance. Uses PostgreSQL UTC
 * `clock_timestamp()` for both `AuctionPlayer.completedAt` and
 * `AuctionCustomRetentionRtmDecision.settledAt`.
 */
export async function settleResolvedRtmDecision(
  tx: Prisma.TransactionClient,
  input: Readonly<{
    auctionId: string;
    auctionPlayerId: string;
    acceptedBidId: string;
    originDigest: string;
    decision: RtmDecisionState;
  }>,
  afterSettlement: RtmSettlementContinuation,
): Promise<SettledRtmPurchase> {
  const { auctionId, auctionPlayerId, acceptedBidId, originDigest, decision } = input;
  const winner = decision.winningTeamId;

  if (
    decision.phase !== 'RESOLVED' ||
    !winner ||
    (
      decision.outcome === 'FORMER_TEAM_MATCHED'
        ? winner !== decision.formerTeamId
        : (
            decision.outcome !== 'FORMER_TEAM_DECLINED' &&
            decision.outcome !== 'FORMER_TEAM_EXPIRED'
          ) ||
          winner !== decision.highestBidderTeamId
    )
  ) reject('invalid resolved winner');

  const completedAt = await readDatabaseUtcTimestamp(tx);

  // 1. Deduct the actual final price exactly once.
  const purse = await tx.auctionTeam.updateMany({
    where: {
      id: winner,
      auctionId,
      squadCompletedAt: null,
      remainingPurse: { gte: decision.currentPrice },
    },
    data: {
      remainingPurse: { decrement: decision.currentPrice },
    },
  });

  if (purse.count !== 1) reject('winning purse update failed');

  // 2. Allocate the expired live player exactly once.
  const player = await tx.auctionPlayer.updateMany({
    where: {
      id: auctionPlayerId,
      auctionId,
      status: 'LIVE',
      teamId: null,
      soldPrice: null,
    },
    data: {
      status: 'SOLD',
      teamId: winner,
      soldPrice: decision.currentPrice,
      completedAt,
    },
  });

  if (player.count !== 1) reject('player settlement failed');

  // 3. Permanently mark the same resolved revision as settled.
  const settled =
    await tx.auctionCustomRetentionRtmDecision.updateMany({
      where: {
        auctionId,
        auctionPlayerId,
        acceptedBidId,
        originDigest,
        revision: decision.revision,
        phase: 'RESOLVED',
        winningTeamId: winner,
        currentPrice: decision.currentPrice,
        settledAt: null,
      },
      data: { settledAt: completedAt },
    });

  if (settled.count !== 1) reject('settlement marker failed');

  const result: SettledRtmPurchase = Object.freeze({
    auctionId,
    auctionPlayerId,
    winningTeamId: winner,
    price: decision.currentPrice,
    decision,
  });

  // 4. Required shared-engine continuation inside this transaction.
  // Failure must abort the decision, purse, player and marker writes.
  await afterSettlement(tx, result);

  return result;
}

/**
 * Shared authorized RTM decision transaction for both Existing League
 * and Fully Customised modes.
 */
export async function advanceAuthorizedRtmDecisionForOrigin(
  tx: Prisma.TransactionClient,
  auth: AuthenticatedSession,
  loaded: LoadedLiveRtmOrigin,
  auctionPlayerId: string,
  command: RtmStoreCommand,
  afterSettlement: RtmSettlementContinuation,
  inspectEligibility: typeof inspectLiveRtmEligibilityForOrigin =
    inspectLiveRtmEligibilityForOrigin,
) {
  const auctionId = loaded.auctionId;
  const request = command.kind === 'EXPIRE'
    ? {
        auctionId,
        permission: 'CONTROL' as const,
      }
    : {
        auctionId,
        teamId: command.actorTeamId,
        permission: 'BID' as const,
      };

  // Existing lock order: user, session, auction, team.
  const actor = await authorizeAuctionTransaction(tx, auth, request);

  function assertFreshActor(): void {
    if (
      actor.auctionId !== auctionId ||
      actor.permission !== request.permission ||
      actor.emailVerified !== true ||
      actor.userId !== auth.identity.userId ||
      actor.sessionId !== auth.identity.sessionId ||
      !Number.isSafeInteger(actor.sessionExpiresAt) ||
      actor.sessionExpiresAt <= Date.now() ||
      (
        command.kind !== 'EXPIRE' &&
        actor.teamId !== command.actorTeamId
      )
    ) reject('stale or unauthorized decision actor');
  }

  assertFreshActor();

  const context = loaded.purchaseContext;

  const row = await tx.auctionCustomRetentionRtmDecision.findUnique({
    where: {
      auctionId_auctionPlayerId: {
        auctionId,
        auctionPlayerId,
      },
    },
  });

  if (
    !row ||
    row.auctionId !== auctionId ||
    row.auctionPlayerId !== auctionPlayerId ||
    row.originDigest !== loaded.originDigest ||
    row.settledAt !== null ||
    row.phase === 'RESOLVED' ||
    row.revision !== command.expectedRevision
  ) reject('stale authoritative decision');

  const candidate = await tx.auctionPlayer.findFirst({
    where: {
      auctionId,
      id: auctionPlayerId,
      status: 'LIVE',
    },
  });

  if (
    !candidate ||
    context.pool.find(
      player => player.playerId === candidate.playerId,
    )?.formerTeamId !== row.formerTeamId
  ) reject('authoritative former-team substitution');

  const acceptedPrice = row.initialPrice.toFixed(2);

  const binding = Object.freeze({
    auctionId,
    auctionPlayerId,
    acceptedBidId: row.acceptedBidId,
    originDigest: row.originDigest,
  });

  async function validatePurchase(
    teamId: string,
    price: string,
  ): Promise<void> {
    const amount = exactAuctionMoney(price);
    const initial = exactAuctionMoney(acceptedPrice);

    if (amount < initial) reject('price below accepted bid');

    const verifiedAmount =
      await validateCustomRetentionRtmPurchaseTransaction(
        tx,
        context,
        {
          auctionId,
          auctionPlayerId,
          teamId,
          amount: price,
          acceptedBidId: binding.acceptedBidId,
          acceptedBidTeamId: row!.highestBidderTeamId,
          acceptedBidPrice: acceptedPrice,
          purpose:
            teamId === row!.highestBidderTeamId && amount > initial
              ? 'FINAL_PRICE_INCREASE'
              : 'ACCEPTED_PRICE',
        },
      );

    if (verifiedAmount !== amount) {
      reject('purchase amount reconciliation failed');
    }
  }

  async function validateFormerTeam(price: string): Promise<void> {
    const eligibility = await inspectEligibility(
      tx, loaded, auctionPlayerId, price,
    );

    if (!eligibility.eligibility.eligible) {
      reject('former team no longer eligible');
    }
  }

  const next = await advanceStoredRtmDecision(
    tx,
    binding,
    command,
    async (lockedTx, state, verifiedCommand) => {
      if (
        lockedTx !== tx ||
        state.auctionId !== auctionId ||
        state.auctionPlayerId !== auctionPlayerId ||
        state.revision !== row.revision ||
        state.formerTeamId !== row.formerTeamId ||
        state.highestBidderTeamId !== row.highestBidderTeamId ||
        state.initialPrice !== acceptedPrice ||
        state.currentPrice !== row.currentPrice.toFixed(2)
      ) reject('decision changed during validation');

      const bidderPrice = verifiedCommand.kind === 'RAISE_PRICE'
        ? verifiedCommand.finalPrice
        : state.currentPrice;

      await validatePurchase(state.highestBidderTeamId, bidderPrice);

      if (
        verifiedCommand.kind === 'EXERCISE' ||
        verifiedCommand.kind === 'MATCH'
      ) {
        await validateFormerTeam(state.currentPrice);
      }

      assertFreshActor();
    },
  );

  if (next.phase !== 'RESOLVED') {
    return Object.freeze({
      decision: next,
      settlement: null,
    });
  }

  const winner = next.winningTeamId;

  if (!winner) reject('invalid resolved winner');

  if (next.outcome === 'FORMER_TEAM_MATCHED') {
    await validateFormerTeam(next.currentPrice);
  }

  await validatePurchase(winner, next.currentPrice);

  assertFreshActor();

  const settlement = await settleResolvedRtmDecision(
    tx,
    {
      auctionId,
      auctionPlayerId,
      acceptedBidId: binding.acceptedBidId,
      originDigest: binding.originDigest,
      decision: next,
    },
    afterSettlement,
  );

  return Object.freeze({
    decision: next,
    settlement,
  });
}

/**
 * Existing League internal decision transaction.
 *
 * No controller or scheduler currently calls this function.
 * Team commands require the existing authenticated BID permission.
 * Explicit expiry processing requires authenticated CONTROL permission.
 * Automated expiry belongs in `processExpiredRtmDecisions`.
 */
export async function advanceAuthorizedExistingLeagueRtmDecision(
  tx: Prisma.TransactionClient,
  auth: AuthenticatedSession,
  auctionId: string,
  auctionPlayerId: string,
  command: RtmStoreCommand,
  afterSettlement: RtmSettlementContinuation,
) {
  const origin = await loadExistingLeagueLiveRtmOrigin(
    tx, auctionId,
  );

  const loaded: LoadedLiveRtmOrigin = {
    auctionId,
    originDigest: origin.live.originDigest,
    slots: origin.slots,
    purchaseContext: origin.live.purchaseContext,
  };

  return advanceAuthorizedRtmDecisionForOrigin(
    tx,
    auth,
    loaded,
    auctionPlayerId,
    command,
    afterSettlement,
    async (lockedTx, _loaded, playerId, price) =>
      inspectExistingLeagueLiveRtmEligibility(
        lockedTx, auctionId, playerId, price,
      ),
  );
}

/**
 * Transaction-owning internal wrapper.
 * No HTTP registration or timer registration is introduced.
 */
export async function executeAuthorizedExistingLeagueRtmDecision(
  prisma: Pick<PrismaClient, '$transaction'>,
  auth: AuthenticatedSession,
  auctionId: string,
  auctionPlayerId: string,
  command: RtmStoreCommand,
  afterSettlement: RtmSettlementContinuation,
) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    return advanceAuthorizedExistingLeagueRtmDecision(
      tx,
      auth,
      auctionId,
      auctionPlayerId,
      command,
      afterSettlement,
    );
  });
}

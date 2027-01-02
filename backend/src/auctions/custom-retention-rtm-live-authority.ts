import type {
  Prisma,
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
  evaluateCustomRetentionRtmEligibility,
  type CustomRetentionRtmEligibility,
} from './custom-retention-rtm-eligibility.js';

import type {
  calculateCustomRetentionSlots,
} from './custom-retention-slot-policy.js';

export type LoadedLiveRtmOrigin = Readonly<{
  auctionId: string;
  originDigest: string;
  slots: Parameters<typeof calculateCustomRetentionSlots>[0];
  purchaseContext: VerifiedRtmPurchaseContext;
}>;

import {
  validateCustomRetentionRtmPurchaseTransaction,
  type VerifiedRtmPurchaseContext,
} from './custom-retention-rtm-purchase.js';

import {
  decodeStoredRtmDecision,
  openStoredRtmDecision,
} from './custom-retention-rtm-store.js';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

type HistoryEntry = Readonly<{
  auctionId: string;
  auctionPlayerId: string;
  originDigest: string;
  formerTeamId: string;
  highestBidderTeamId: string;
  winningTeamId: string | null;
  phase: string;
  outcome: string | null;
  currentPrice: string;
}>;

type SoldEntry = Readonly<{
  id: string;
  auctionId: string;
  playerId: string;
  teamId: string | null;
  status: string;
  soldPrice: string | null;
}>;

function reject(reason: string): never {
  throw new Error(`Live RTM authority rejected: ${reason}`);
}

/**
 * Count only settled, provenance-bound RTM matches.
 * Declines and expirations must reconcile with the actual sold player
 * but never consume a retention entitlement.
 */
export function reconcileSettledRtmSelections(
  context: VerifiedRtmPurchaseContext,
  originDigest: string,
  history: readonly HistoryEntry[],
  sold: readonly SoldEntry[],
) {
  const teams = new Map(context.teams.map(t => [t.id, t]));
  const pool = new Map(context.pool.map(p => [p.playerId, p]));
  const players = new Map(sold.map(p => [p.id, p]));
  const seen = new Set<string>();
  const selections: { playerKey: string; teamCode: string }[] = [];

  if (
    teams.size !== context.teams.length ||
    pool.size !== context.pool.length ||
    players.size !== sold.length ||
    !/^[0-9a-f]{64}$/.test(originDigest)
  ) reject('duplicate or invalid origin identities');

  for (const row of history) {
    const player = players.get(row.auctionPlayerId);
    const former = teams.get(row.formerTeamId);
    const bidder = teams.get(row.highestBidderTeamId);

    if (
      seen.has(row.auctionPlayerId) ||
      row.auctionId !== context.auctionId ||
      row.originDigest !== originDigest ||
      row.phase !== 'RESOLVED' ||
      !former ||
      !bidder ||
      former.id === bidder.id ||
      !player ||
      player.auctionId !== context.auctionId ||
      player.status !== 'SOLD' ||
      player.teamId !== row.winningTeamId ||
      pool.get(player.playerId)?.formerTeamId !== former.id ||
      player.soldPrice === null ||
      exactAuctionMoney(player.soldPrice) !==
        exactAuctionMoney(row.currentPrice) ||
      exactAuctionMoney(row.currentPrice) <= 0n
    ) reject('settled RTM provenance mismatch');

    seen.add(row.auctionPlayerId);

    if (row.outcome === 'FORMER_TEAM_MATCHED') {
      if (row.winningTeamId !== former.id) {
        reject('invalid matched team');
      }

      selections.push({
        playerKey: player.playerId,
        teamCode: former.teamCode,
      });
    } else if (
      row.outcome === 'FORMER_TEAM_DECLINED' ||
      row.outcome === 'FORMER_TEAM_EXPIRED'
    ) {
      if (row.winningTeamId !== bidder.id) {
        reject('invalid highest bidder outcome');
      }
    } else reject('unknown settled outcome');
  }

  return Object.freeze(
    selections.map(row => Object.freeze(row)),
  );
}

function ordinaryIneligible(
  reason: Extract<CustomRetentionRtmEligibility, { eligible: false }>['reason'],
) {
  return Object.freeze({
    eligibility: Object.freeze({
      eligible: false as const,
      reason,
    }),
    opening: null,
  });
}

/**
 * Shared live RTM eligibility evaluator for both Existing League and
 * Fully Customised Custom Retention modes.
 *
 * Ordinary ineligibility (RTM disabled, nonparticipating/ownerless former
 * team, former team already leading, no remaining entitlement, etc.) returns
 * `{ eligible: false, opening: null }` so normal auction settlement proceeds.
 * Corrupted/inconsistent authoritative data throws and fails closed.
 */
export async function inspectLiveRtmEligibilityForOrigin(
  tx: Prisma.TransactionClient,
  loaded: LoadedLiveRtmOrigin,
  auctionPlayerId: string,
  requestedMatchPrice?: string,
) {
  const auctionId = loaded.auctionId;
  const context = loaded.purchaseContext;

  const [candidate, highest, teams, retained, purchased, history] =
    await Promise.all([
      tx.auctionPlayer.findFirst({
        where: { id: auctionPlayerId, auctionId, status: 'LIVE' },
      }),
      tx.bid.findFirst({
        where: { auctionId, auctionPlayerId, status: 'VALID' },
        orderBy: [
          { amount: 'desc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
      }),
      tx.auctionTeam.findMany({ where: { auctionId } }),
      tx.auctionRetainedPlayer.findMany({ where: { auctionId } }),
      tx.auctionPlayer.findMany({
        where: { auctionId, status: 'SOLD' },
      }),
      tx.auctionCustomRetentionRtmDecision.findMany({
        where: { auctionId, settledAt: { not: null } },
      }),
    ]);

  if (!candidate || !highest) reject('missing live accepted bid');

  const pool = context.pool.find(
    player => player.playerId === candidate.playerId,
  );

  const bidder = teams.find(team => team.id === highest.teamId);

  // Corrupted provenance: candidate missing from pool or bid team missing.
  if (!pool || !bidder) {
    reject('corrupted live candidate or highest bidder provenance');
  }

  // Ordinary ineligibility: RTM disabled in Fully Customised mode.
  if (
    loaded.slots.rules.mode === 'CUSTOM' &&
    !loaded.slots.rules.rtmEnabled
  ) {
    return ordinaryIneligible('RTM_DISABLED');
  }

  // Ordinary ineligibility: player has no participating former team
  // (e.g. nonparticipating or removed ownerless former team).
  if (pool.formerTeamId === null) {
    return ordinaryIneligible('PLAYER_NOT_ELIGIBLE');
  }

  const former = teams.find(team => team.id === pool.formerTeamId);

  // Corrupted provenance: non-null formerTeamId does not exist in auction.
  if (!former) {
    reject('corrupted former-team provenance');
  }

  // Ordinary ineligibility: former team has no owner.
  if (!former.ownerUserId) {
    return ordinaryIneligible('TEAM_WITHOUT_OWNER');
  }

  // Ordinary ineligibility: former team already holds the highest bid.
  if (former.id === bidder.id) {
    return ordinaryIneligible('FORMER_TEAM_ALREADY_LEADING');
  }

  const successfulRtmSelections = reconcileSettledRtmSelections(
    context,
    loaded.originDigest,
    history.map(row => ({
      ...decodeStoredRtmDecision(row),
      originDigest: row.originDigest,
    })),
    purchased.map(row => ({
      ...row,
      soldPrice: row.soldPrice?.toFixed(2) ?? null,
    })),
  );

  const highestPrice = highest.amount.toFixed(2);
  const matchPrice = requestedMatchPrice ?? highestPrice;

  if (
    exactAuctionMoney(matchPrice) <
      exactAuctionMoney(highestPrice)
  ) reject('match price below accepted bid');

  const eligibilityInput = {
    auctionId,
    format: 'CUSTOM_RETENTION' as const,
    slots: loaded.slots,
    successfulRtmSelections,
    player: {
      auctionId,
      playerKey: candidate.playerId,
      rtmEligibleFormerTeamCode: former.teamCode,
      disposition: 'AUCTION_POOL' as const,
    },
    formerTeam: {
      auctionId,
      teamCode: former.teamCode,
      ownerUserId: former.ownerUserId,
      remainingPurse: former.remainingPurse.toFixed(2),
      squadSize:
        retained.filter(row => row.teamId === former.id).length +
        purchased.filter(row => row.teamId === former.id).length,
      squadCompleted: former.squadCompletedAt !== null,
    },
    highestBidTeam: {
      auctionId,
      teamCode: bidder.teamCode,
    },
    matchPrice,
    sharedPurchaseEligible: false,
  };

  // Do not grant eligibility before transactional purchase validation.
  const preliminary = evaluateCustomRetentionRtmEligibility(
    eligibilityInput,
  );

  if (
    preliminary.eligible ||
    preliminary.reason !== 'SHARED_PURCHASE_RESTRICTION'
  ) {
    return Object.freeze({
      eligibility: preliminary,
      opening: null,
    });
  }

  const purchase = {
    auctionId,
    auctionPlayerId,
    amount: highestPrice,
    acceptedBidId: highest.id,
    acceptedBidPrice: highestPrice,
    acceptedBidTeamId: bidder.id,
    purpose: 'ACCEPTED_PRICE' as const,
  };

  // Reconcile the original highest bidder as well as the former team.
  await validateCustomRetentionRtmPurchaseTransaction(
    tx, context, {
      ...purchase,
      teamId: bidder.id,
      amount: matchPrice,
      purpose:
        exactAuctionMoney(matchPrice) >
          exactAuctionMoney(highestPrice)
          ? 'FINAL_PRICE_INCREASE'
          : 'ACCEPTED_PRICE',
    },
  );

  await validateCustomRetentionRtmPurchaseTransaction(
    tx, context, {
      ...purchase,
      teamId: former.id,
      amount: matchPrice,
    },
  );

  const eligibility = evaluateCustomRetentionRtmEligibility({
    ...eligibilityInput,
    sharedPurchaseEligible: true,
  });

  return Object.freeze({
    eligibility,
    opening: eligibility.eligible
      ? Object.freeze({
          auctionId,
          auctionPlayerId,
          formerTeamId: former.id,
          highestBidderTeamId: bidder.id,
          highestBidPrice: highestPrice,
          acceptedBidId: highest.id,
          originDigest: loaded.originDigest,
        })
      : null,
  });
}

/**
 * Server-side authority only.
 * The caller must authenticate before acquiring the parent lock.
 * No owner, entitlement, highest bid or money value comes from HTTP.
 */
export async function inspectExistingLeagueLiveRtmEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
  auctionPlayerId: string,
  requestedMatchPrice?: string,
) {
  const origin = await loadExistingLeagueLiveRtmOrigin(
    tx, auctionId,
  );

  return inspectLiveRtmEligibilityForOrigin(
    tx,
    {
      auctionId,
      originDigest: origin.live.originDigest,
      slots: origin.slots,
      purchaseContext: origin.live.purchaseContext,
    },
    auctionPlayerId,
    requestedMatchPrice,
  );
}

/**
 * Internal, authenticated opening transaction.
 *
 * Not registered in any controller, timer or auction service.
 * Production integration remains prohibited until atomic settlement
 * and the required live database guards are verified.
 */
export async function openAuthorizedExistingLeagueRtmDecision(
  tx: Prisma.TransactionClient,
  auth: AuthenticatedSession,
  auctionId: string,
  auctionPlayerId: string,
) {
  const actor = await authorizeAuctionTransaction(
    tx, auth, { auctionId, permission: 'CONTROL' },
  );

  const result = await inspectExistingLeagueLiveRtmEligibility(
    tx, auctionId, auctionPlayerId,
  );

  if (!result.eligibility.eligible || !result.opening) {
    reject('RTM opening is not eligible');
  }

  const opening = result.opening;

  return openStoredRtmDecision(
    tx, opening,
    async (_tx, input) => {
      if (
        actor.auctionId !== input.auctionId ||
        actor.permission !== 'CONTROL' ||
        actor.emailVerified !== true ||
        actor.userId !== auth.identity.userId ||
        actor.sessionId !== auth.identity.sessionId ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= Date.now() ||
        input.originDigest !== opening.originDigest ||
        input.acceptedBidId !== opening.acceptedBidId ||
        input.auctionPlayerId !== opening.auctionPlayerId ||
        input.formerTeamId !== opening.formerTeamId ||
        input.highestBidderTeamId !== opening.highestBidderTeamId ||
        input.highestBidPrice !== opening.highestBidPrice
      ) reject('stale authorization or opening binding');
    },
  );
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  validateOfficialFreshSquadBidTransaction,
} from './shared-auction-transactional-bid.js';

import {
  FRESH_SQUAD_BIDDING_MS,
} from './fresh-squad-live-timer.policy.js';

import {
  auctionBidAmountToMinorUnits,
} from './shared-auction-rules.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface AuthorizedFreshSquadBidInput {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly teamId: string;
  readonly amount: number;
}

/**
 * Internal authenticated bid transaction.
 * No public route or realtime event registration.
 */
export async function placeAuthorizedFreshSquadBid(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  input: AuthorizedFreshSquadBidInput,
) {
  if (
    !input ||
    ![input.auctionId, input.auctionPlayerId, input.teamId]
      .every(id =>
        typeof id === 'string' &&
        id.length === 36 &&
        UUID.test(id),
      ) ||
    typeof input.amount !== 'number' ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0
  ) {
    throw new BadRequestException('Invalid bid request.');
  }

  const {
    auctionId,
    auctionPlayerId,
    teamId,
    amount,
  } = input;

  const amountMinor = auctionBidAmountToMinorUnits(amount);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      { auctionId, teamId, permission: 'BID' },
    );

    function assertAuthority() {
      if (
        actor.auctionId !== auctionId ||
        actor.teamId !== teamId ||
        actor.permission !== 'BID' ||
        actor.userId !== authenticated.identity.userId ||
        actor.sessionId !== authenticated.identity.sessionId ||
        actor.emailVerified !== true ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= Date.now() ||
        !Number.isSafeInteger(
          authenticated.identity.expiresAt,
        ) ||
        authenticated.identity.expiresAt <=
          Math.floor(Date.now() / 1000)
      ) {
        throw new ForbiddenException(
          'Auction permission denied.',
        );
      }
    }

    assertAuthority();

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
    });

    if (
      !auction ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'ACTIVE' ||
      auction.phase !== 'BIDDING' ||
      auction.emergencyPausedAt !== null ||
      auction.emergencyPauseRemainingMs !== null ||
      auction.emergencyPausePhase !== null ||
      auction.emergencyPausePlayerId !== null
    ) {
      throw new ConflictException(
        'Auction is not accepting bids.',
      );
    }

    const locked = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      SELECT "id"
      FROM public."AuctionPlayer"
      WHERE "id" = \${auctionPlayerId}::uuid
        AND "auctionId" = \${auctionId}::uuid
      FOR UPDATE
    `;

    if (
      locked.length !== 1 ||
      locked[0]?.id !== auctionPlayerId
    ) {
      throw new ConflictException(
        'Auction player unavailable.',
      );
    }

    const live = await tx.auctionPlayer.findUnique({
      where: { id: auctionPlayerId },
    });

    if (
      !live ||
      live.auctionId !== auctionId ||
      live.status !== 'LIVE' ||
      !live.biddingEndsAt ||
      live.biddingEndsAt.getTime() <= Date.now()
    ) {
      throw new ConflictException(
        'The intended player is no longer accepting bids.',
      );
    }

    const team = await tx.auctionTeam.findUnique({
      where: { id: teamId },
    });

    if (
      !team ||
      team.auctionId !== auctionId ||
      team.ownerUserId !== actor.userId
    ) {
      throw new ForbiddenException(
        'Auction permission denied.',
      );
    }

    if (
      team.squadCompletedAt !== null ||
      team.squadCompletionSource !== null
    ) {
      throw new ConflictException(
        'Completed squads cannot place bids.',
      );
    }

    const highest = await tx.bid.findFirst({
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
    });

    if (highest?.teamId === teamId) {
      throw new ConflictException(
        'The leading team cannot bid again.',
      );
    }

    const validatedAmount =
      await validateOfficialFreshSquadBidTransaction(
        tx,
        {
          auctionId,
          auctionPlayerId,
          teamId,
          amount,
        },
      );

    if (validatedAmount !== amountMinor) {
      throw new ConflictException(
        'Validated bid amount mismatch.',
      );
    }

    assertAuthority();

    const now = new Date();

    if (live.biddingEndsAt.getTime() <= now.getTime()) {
      throw new ConflictException(
        'The bidding timer has expired.',
      );
    }

    const biddingEndsAt = new Date(
      now.getTime() + FRESH_SQUAD_BIDDING_MS,
    );

    const bid = await tx.bid.create({
      data: {
        auctionId,
        auctionPlayerId,
        teamId,
        amount,
        status: 'VALID',
        createdAt: now,
      },
      select: {
        id: true,
        auctionId: true,
        auctionPlayerId: true,
        teamId: true,
        amount: true,
        status: true,
      },
    });

    const updated = await tx.auctionPlayer.updateMany({
      where: {
        id: auctionPlayerId,
        auctionId,
        status: 'LIVE',
        biddingEndsAt: live.biddingEndsAt,
      },
      data: { biddingEndsAt },
    });

    if (updated.count !== 1) {
      throw new ConflictException(
        'Bidding state changed.',
      );
    }

    assertAuthority();

    return Object.freeze({
      bidId: bid.id,
      auctionId,
      auctionPlayerId,
      teamId,
      amount: bid.amount.toString(),
      biddingEndsAt: biddingEndsAt.toISOString(),
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

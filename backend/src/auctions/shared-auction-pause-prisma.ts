import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  captureAuctionPauseRemainingMs,
  restoreAuctionPauseDeadline,
} from './shared-auction-pause.policy.js';

type PauseAction = 'PAUSE' | 'RESUME';

function conflict(message: string): never {
  throw new ConflictException(message);
}

function assertFreshAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.permission !== 'CONTROL' ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Emergency pause authority expired.',
    );
  }
}

async function readLivePlayers(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return tx.auctionPlayer.findMany({
    where: {
      auctionId,
      status: 'LIVE',
    },
    select: {
      id: true,
      auctionId: true,
      status: true,
      setNumber: true,
      teamId: true,
      soldPrice: true,
      completedAt: true,
      biddingStartedAt: true,
      biddingEndsAt: true,
    },
    take: 2,
  });
}

/**
 * Internal host-authorized emergency timer control.
 *
 * All mutations occur under the existing parent auction lock.
 * No bids, purses, results or queue positions are modified.
 *
 * Public routing remains disabled until lifecycle integration
 * and isolated PostgreSQL verification are complete.
 */
export async function controlAuthorizedAuctionPause(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  action: PauseAction,
) {
  if (action !== 'PAUSE' && action !== 'RESUME') {
    conflict('Invalid emergency pause action.');
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId,
        permission: 'CONTROL',
      },
    );

    assertFreshAuthority(authenticated, actor);

    const id = actor.auctionId;

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (
      !auction ||
      auction.id !== id ||
      auction.hostUserId !== actor.userId
    ) {
      throw new ForbiddenException(
        'Emergency pause requires the auction host.',
      );
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      !auction.configurationLockedAt ||
      !auction.queueFinalizedAt ||
      !auction.rulebookId ||
      !auction.datasetId
    ) {
      conflict('Unsupported emergency pause workflow.');
    }

    if (
      auction.phase !== 'BIDDING' &&
      auction.phase !== 'SET_PREPARATION'
    ) {
      conflict('Auction phase cannot be paused or resumed.');
    }

    const phase = auction.phase;

    const maximumRemainingMs =
      phase === 'BIDDING' ? FRESH_SQUAD_BIDDING_MS : 60000;

    const expectedStatus =
      action === 'PAUSE' ? 'ACTIVE' : 'PAUSED';

    if (auction.status !== expectedStatus) {
      conflict('Invalid auction status for emergency control.');
    }

    const livePlayers = await readLivePlayers(tx, id);

    const livePlayer =
      phase === 'BIDDING' ? livePlayers[0] : undefined;

    if (
      auction.queueMode !== 'ALL_PLAYERS' &&
      auction.queueMode !== 'SET_WISE'
    ) {
      conflict('Invalid auction queue mode.');
    }

    if (auction.queueMode === 'SET_WISE') {
      if (
        auction.currentSetNumber === null ||
        !Number.isSafeInteger(auction.currentSetNumber) ||
        auction.currentSetNumber <= 0
      ) {
        conflict('Invalid current auction set.');
      }
    } else if (auction.currentSetNumber !== null) {
      conflict('Unexpected current auction set.');
    }

    if (phase === 'BIDDING') {
      if (
        livePlayers.length !== 1 ||
        !livePlayer ||
        livePlayer.auctionId !== id ||
        livePlayer.teamId !== null ||
        livePlayer.soldPrice !== null ||
        livePlayer.completedAt !== null ||
        !livePlayer.biddingStartedAt ||
        !livePlayer.biddingEndsAt ||
        !Number.isFinite(
          livePlayer.biddingStartedAt.getTime(),
        ) ||
        livePlayer.biddingStartedAt.getTime() >
          livePlayer.biddingEndsAt.getTime() ||
        livePlayer.setNumber !== auction.currentSetNumber ||
        auction.preparationEndsAt !== null
      ) {
        conflict('Invalid live bidding pause state.');
      }
    } else {
      if (
        livePlayers.length !== 0 ||
        auction.queueMode !== 'SET_WISE' ||
        !auction.preparationEndsAt
      ) {
        conflict('Invalid preparation pause state.');
      }
    }

    const deadline =
      phase === 'BIDDING'
        ? livePlayer?.biddingEndsAt
        : auction.preparationEndsAt;

    if (
      !deadline ||
      !Number.isFinite(deadline.getTime())
    ) {
      conflict('Missing or invalid auction timer.');
    }

    const playerId = livePlayer?.id ?? null;

    const originalState = {
      id,
      hostUserId: actor.userId,
      format: auction.format,
      mode: auction.mode,
      status: auction.status,
      phase,
      queueMode: auction.queueMode,
      currentSetNumber: auction.currentSetNumber,
      configurationLockedAt: auction.configurationLockedAt,
      queueFinalizedAt: auction.queueFinalizedAt,
      preparationEndsAt: auction.preparationEndsAt,
      emergencyPausedAt: auction.emergencyPausedAt,
      emergencyPauseRemainingMs:
        auction.emergencyPauseRemainingMs,
      emergencyPausePhase: auction.emergencyPausePhase,
      emergencyPausePlayerId: auction.emergencyPausePlayerId,
    } satisfies Prisma.AuctionWhereInput;

    assertFreshAuthority(authenticated, actor);

    const now = new Date();

    if (action === 'PAUSE') {
      if (
        auction.emergencyPausedAt !== null ||
        auction.emergencyPauseRemainingMs !== null ||
        auction.emergencyPausePhase !== null ||
        auction.emergencyPausePlayerId !== null
      ) {
        conflict('Unexpected existing emergency pause metadata.');
      }

      const remainingMs =
        captureAuctionPauseRemainingMs(deadline, now);

      if (remainingMs > maximumRemainingMs) {
        conflict('Invalid emergency pause duration.');
      }

      const updated = await tx.auction.updateMany({
        where: originalState,
        data: {
          status: 'PAUSED',
          emergencyPausedAt: now,
          emergencyPauseRemainingMs: remainingMs,
          emergencyPausePhase: phase,
          emergencyPausePlayerId: playerId,
        },
      });

      if (updated.count !== 1) {
        conflict('Auction changed during emergency pause.');
      }

      assertFreshAuthority(authenticated, actor);

      return Object.freeze({
        auctionId: id,
        status: 'PAUSED' as const,
        phase,
        livePlayerId: playerId,
        emergencyPausedAt: now.toISOString(),
        remainingMs,
        biddingEndsAt: null,
        preparationEndsAt: null,
      });
    }

    const pausedAt = auction.emergencyPausedAt;
    const remainingMs = auction.emergencyPauseRemainingMs;

    if (
      !pausedAt ||
      !Number.isFinite(pausedAt.getTime()) ||
      pausedAt.getTime() > now.getTime() ||
      remainingMs === null ||
      !Number.isSafeInteger(remainingMs) ||
      remainingMs <= 0 ||
      remainingMs > maximumRemainingMs ||
      auction.emergencyPausePhase !== phase ||
      auction.emergencyPausePlayerId !== playerId ||
      deadline.getTime() - pausedAt.getTime() !== remainingMs
    ) {
      conflict('Invalid persisted emergency pause state.');
    }

    const restoredDeadline =
      restoreAuctionPauseDeadline(remainingMs, now);

    if (phase === 'BIDDING') {
      if (!livePlayer) {
        conflict('Missing paused live player.');
      }

      const playerUpdate = await tx.auctionPlayer.updateMany({
        where: {
          id: livePlayer.id,
          auctionId: id,
          status: 'LIVE',
          teamId: null,
          soldPrice: null,
          completedAt: null,
          setNumber: livePlayer.setNumber,
          biddingStartedAt: livePlayer.biddingStartedAt,
          biddingEndsAt: livePlayer.biddingEndsAt,
        },
        data: {
          biddingEndsAt: restoredDeadline,
        },
      });

      if (playerUpdate.count !== 1) {
        conflict('Paused live player state changed.');
      }
    }

    assertFreshAuthority(authenticated, actor);

    const auctionUpdate = await tx.auction.updateMany({
      where: originalState,
      data: {
        status: 'ACTIVE',
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
        preparationEndsAt:
          phase === 'SET_PREPARATION'
            ? restoredDeadline
            : null,
      },
    });

    if (auctionUpdate.count !== 1) {
      conflict('Auction changed during emergency resume.');
    }

    assertFreshAuthority(authenticated, actor);

    return Object.freeze({
      auctionId: id,
      status: 'ACTIVE' as const,
      phase,
      livePlayerId: playerId,
      emergencyPausedAt: null,
      remainingMs,
      biddingEndsAt:
        phase === 'BIDDING'
          ? restoredDeadline.toISOString()
          : null,
      preparationEndsAt:
        phase === 'SET_PREPARATION'
          ? restoredDeadline.toISOString()
          : null,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

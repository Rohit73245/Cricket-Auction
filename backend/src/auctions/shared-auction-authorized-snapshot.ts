import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type {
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
  projectAuctionPauseSnapshot,
} from './shared-auction-pause-snapshot.js';

import {
  readLockedAuthorizedPausedFreshSquadReauction,
} from './fresh-squad-reauction-authorized-recovery.js';

import {
  readLockedAuthorizedActiveFreshSquadReauction,
} from './fresh-squad-reauction-active-recovery.js';

function assertSnapshotAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.permission !== 'WATCH' ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Auction snapshot authority expired.',
    );
  }
}

/**
 * Internal authorized timer-recovery snapshot.
 *
 * Not a public HTTP or WebSocket handler.
 * Does not authorize anonymous access.
 * Does not activate the formatted auction lifecycle.
 */
export async function readAuthorizedFreshSquadSnapshot(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId,
        permission: 'WATCH',
      },
    );

    assertSnapshotAuthority(authenticated, actor);

    if (actor.auctionId !== auctionId) {
      throw new ForbiddenException(
        'Auction snapshot authority mismatch.',
      );
    }

    const auction = await tx.auction.findUnique({
      where: {
        id: actor.auctionId,
      },
      select: {
        id: true,
        name: true,
        status: true,
        phase: true,
        mode: true,
        format: true,
        visibility: true,
        leagueId: true,
        season: true,
        queueMode: true,
        currentSetNumber: true,
        preparationEndsAt: true,
        configurationLockedAt: true,
        queueFinalizedAt: true,
        rulebookId: true,
        datasetId: true,
        emergencyPausedAt: true,
        emergencyPauseRemainingMs: true,
        emergencyPausePhase: true,
        emergencyPausePlayerId: true,
      },
    });

    if (!auction || auction.id !== actor.auctionId) {
      throw new NotFoundException('Auction unavailable.');
    }

    if (
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      !auction.configurationLockedAt ||
      !auction.queueFinalizedAt ||
      !auction.rulebookId ||
      !auction.datasetId ||
      (
        auction.status !== 'ACTIVE' &&
        auction.status !== 'PAUSED'
      ) ||
      (
        auction.phase !== 'BIDDING' &&
        auction.phase !== 'SET_PREPARATION'
      )
    ) {
      throw new ConflictException(
        'Unsupported formatted auction recovery state.',
      );
    }

    const players = await tx.auctionPlayer.findMany({
      where: {
        auctionId: auction.id,
      },
      orderBy: {
        queueOrder: 'asc',
      },
      select: {
        id: true,
        auctionId: true,
        playerId: true,
        teamId: true,
        status: true,
        queueOrder: true,
        setNumber: true,
        basePrice: true,
        soldPrice: true,
        biddingStartedAt: true,
        biddingEndsAt: true,
        completedAt: true,
        bids: {
          where: {
            status: 'VALID',
            reauctionAttemptId: null,
          },
          orderBy: [
            { amount: 'desc' },
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
          take: 1,
          select: {
            id: true,
            amount: true,
            teamId: true,
            createdAt: true,
            team: {
              select: {
                id: true,
                teamCode: true,
                teamName: true,
                remainingPurse: true,
              },
            },
          },
        },
      },
    });

    if (players.some(
      player => player.auctionId !== auction.id,
    )) {
      throw new ConflictException(
        'Invalid auction player snapshot.',
      );
    }

    const originalLivePlayers = players.filter(
      player => player.status === 'LIVE',
    );

    const pausedReauctionCandidate =
      auction.status === 'PAUSED' &&
      auction.phase === 'BIDDING' &&
      originalLivePlayers.length === 0 &&
      auction.emergencyPausePhase === 'BIDDING' &&
      auction.emergencyPausedAt !== null &&
      auction.emergencyPausePlayerId !== null &&
      players.some(player =>
        player.id === auction.emergencyPausePlayerId &&
        player.status === 'UNSOLD',
      );

    const activeReauctionRounds =
      await tx.reauctionRound.findMany({
        where: {
          auctionId: auction.id,
          status: 'ACTIVE',
        },
        select: {
          id: true,
          auctionId: true,
          status: true,
        },
        take: 2,
      });

    if (
      activeReauctionRounds.length > 1 ||
      activeReauctionRounds.some(
        round =>
          round.auctionId !== auction.id ||
          round.status !== 'ACTIVE' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
            round.id,
          ),
      ) ||
      (
        activeReauctionRounds.length === 1 &&
        (
          originalLivePlayers.length !== 0 ||
          auction.phase !== 'BIDDING'
        )
      )
    ) {
      throw new ConflictException(
        'Conflicting original and reauction live state.',
      );
    }

    const activeReauctionCandidate =
      auction.status === 'ACTIVE' &&
      auction.phase === 'BIDDING' &&
      players.length > 0 &&
      originalLivePlayers.length === 0 &&
      auction.emergencyPausedAt === null &&
      auction.emergencyPauseRemainingMs === null &&
      auction.emergencyPausePhase === null &&
      auction.emergencyPausePlayerId === null &&
      auction.preparationEndsAt === null;

    if (
      (pausedReauctionCandidate || activeReauctionCandidate) &&
      activeReauctionRounds.length !== 1
    ) {
      throw new ConflictException(
        'Invalid formatted live player state.',
      );
    }

    const reauction = pausedReauctionCandidate
      ? await readLockedAuthorizedPausedFreshSquadReauction(
          tx,
          authenticated,
          actor,
          auction.id,
        )
      : activeReauctionCandidate
        ? await readLockedAuthorizedActiveFreshSquadReauction(
            tx,
            authenticated,
            actor,
            auction.id,
          )
        : null;

    const projection = reauction === null
      ? projectAuctionPauseSnapshot(
          auction,
          players,
          new Date(),
        )
      : (() => {
          const original = players.filter(player =>
            player.id === reauction.auctionPlayerId &&
            player.status === 'UNSOLD',
          );

          if (
            original.length !== 1 ||
            reauction.auctionId !== auction.id ||
            activeReauctionRounds.length !== 1 ||
            reauction.roundId !== activeReauctionRounds[0].id ||
            reauction.status !== auction.status ||
            reauction.phase !== 'BIDDING' ||
            reauction.preparationEndsAt !== null ||
            reauction.canAdvance !== false
          ) {
            throw new ConflictException(
              'Reauction snapshot mismatch.',
            );
          }

          if (reauction.status === 'ACTIVE') {
            const deadline = new Date(reauction.biddingEndsAt);
            const now = Date.now();

            if (
              !activeReauctionCandidate ||
              reauction.emergencyPausedAt !== null ||
              !Number.isFinite(deadline.getTime()) ||
              deadline.toISOString() !== reauction.biddingEndsAt ||
              !Number.isSafeInteger(reauction.remainingMs) ||
              reauction.remainingMs < 0 ||
              reauction.remainingMs > FRESH_SQUAD_BIDDING_MS ||
              deadline.getTime() > now + FRESH_SQUAD_BIDDING_MS
            ) {
              throw new ConflictException(
                'Active reauction timer mismatch.',
              );
            }

            return {
              currentPlayer: null,
              players: players.map(player => ({ ...player })),
              biddingEndsAt: deadline,
              preparationEndsAt: null,
              emergencyPause: null,
            };
          }

          if (
            !pausedReauctionCandidate ||
            reauction.auctionPlayerId !==
              auction.emergencyPausePlayerId ||
            reauction.emergencyPausedAt !==
              auction.emergencyPausedAt?.toISOString() ||
            reauction.remainingMs !==
              auction.emergencyPauseRemainingMs ||
            reauction.biddingEndsAt !== null
          ) {
            throw new ConflictException(
              'Paused reauction snapshot mismatch.',
            );
          }

          return {
            currentPlayer: null,
            players: players.map(player => ({ ...player })),
            biddingEndsAt: null,
            preparationEndsAt: null,
            emergencyPause: {
              status: 'PAUSED' as const,
              phase: 'BIDDING' as const,
              livePlayerId: reauction.auctionPlayerId,
              emergencyPausedAt: reauction.emergencyPausedAt,
              remainingMs: reauction.remainingMs,
              biddingEndsAt: null,
              preparationEndsAt: null,
            },
          };
        })();

    if (
      auction.status === 'PAUSED' &&
      projection.emergencyPause === null
    ) {
      throw new ConflictException(
        'Missing formatted emergency pause state.',
      );
    }

    if (
      reauction === null &&
      (
        (
          auction.phase === 'BIDDING' &&
          originalLivePlayers.length !== 1
        ) ||
        (
          auction.phase === 'SET_PREPARATION' &&
          originalLivePlayers.length !== 0
        )
      )
    ) {
      throw new ConflictException(
        'Invalid formatted live player state.',
      );
    }

    const teams = await tx.auctionTeam.findMany({
      where: {
        auctionId: auction.id,
      },
      orderBy: {
        teamCode: 'asc',
      },
      select: {
        id: true,
        auctionId: true,
        teamCode: true,
        teamName: true,
        totalPurse: true,
        remainingPurse: true,
      },
    });

    if (teams.some(
      team => team.auctionId !== auction.id,
    )) {
      throw new ConflictException(
        'Invalid auction team snapshot.',
      );
    }

    assertSnapshotAuthority(authenticated, actor);

    return {
      sessionExpiresAt: actor.sessionExpiresAt,
      payload: {
        auction: {
          id: auction.id,
          name: auction.name,
          status: auction.status,
          phase: auction.phase,
          mode: auction.mode,
          format: auction.format,
          visibility: auction.visibility,
          leagueId: auction.leagueId,
          season: auction.season,
          queueMode: auction.queueMode,
          currentSetNumber: auction.currentSetNumber,
          preparationEndsAt: projection.preparationEndsAt,
        },
        currentPlayer: projection.currentPlayer,
        players: projection.players,
        biddingEndsAt: projection.biddingEndsAt,
        emergencyPause: projection.emergencyPause,
        ...(reauction === null
          ? {}
          : {
              reauction,
              reauctionCurrentPlayer: {
                ...players.find(
                  player => player.id === reauction.auctionPlayerId,
                )!,
                status: 'LIVE' as const,
                teamId: null,
                soldPrice: null,
                completedAt: null,
                biddingStartedAt: null,
                biddingEndsAt: projection.biddingEndsAt,
                bids: [],
                reauctionAttemptId: reauction.attemptId,
                leadingBidId: reauction.leadingBidId,
                leadingTeamId: reauction.leadingTeamId,
                highestBid: reauction.highestBid,
              },
            }),
        teams,
      },
    };
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

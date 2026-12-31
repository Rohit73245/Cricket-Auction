
import {
  cancelCompletedSquadsDraft,
} from './fresh-squad-reauction-final-review-prisma.js';

import {
  finishLockedReauctionQueueForReview,
} from './fresh-squad-reauction-terminal-queue-prisma.js';

import {
  enterLockedReauctionFinalReview,
} from './fresh-squad-reauction-final-review-prisma.js';

import {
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
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  planVerifiedReauctionSquadDeclaration,
} from './fresh-squad-reauction-completion.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
  teamId: string,
): void {
  const now = Date.now();

  if (
    actor.permission !== 'BID' ||
    actor.emailVerified !== true ||
    actor.auctionId !== auctionId ||
    actor.teamId !== teamId ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Reauction declaration authority is invalid or expired.',
    );
  }
}

/**
 * Internal owner-authorized declaration transaction.
 *
 * Reconstructs original and reauction purchases together.
 * Does not expose an endpoint or register a scheduler.
 *
 * Final-team declaration enters review between rounds,
 * or awaits settlement of the existing live attempt.
 */
export async function declareAuthorizedReauctionSquadComplete(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  input: {
    auctionId: string;
    teamId: string;
  },
) {
  if (
    !input ||
    typeof input.auctionId !== 'string' ||
    typeof input.teamId !== 'string' ||
    !UUID.test(input.auctionId) ||
    !UUID.test(input.teamId)
  ) {
    throw new ConflictException(
      'Invalid reauction declaration identity.',
    );
  }

  const { auctionId, teamId } = Object.freeze({
    auctionId: input.auctionId,
    teamId: input.teamId,
  });

  return prisma.$transaction(
    async tx => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const actor = await authorizeAuctionTransaction(
        tx,
        authenticated,
        {
          auctionId,
          teamId,
          permission: 'BID',
        },
      );

      assertAuthority(
        authenticated, actor, auctionId, teamId,
      );

      const rounds = await tx.reauctionRound.findMany({
        where: {
          auctionId,
          status: {
            in: ['DRAFT', 'FINALIZED', 'ACTIVE'],
          },
        },
        select: {
          id: true,
          auctionId: true,
          status: true,
        },
        take: 2,
      });

      if (
        rounds.length > 1 ||
        rounds.some(round =>
          round.auctionId !== auctionId ||
          !UUID.test(round.id) ||
          !['DRAFT', 'FINALIZED', 'ACTIVE'].includes(round.status)
        )
      ) {
        throw new ConflictException(
          'Unsupported open reauction declaration state.',
        );
      }

      const openRound = rounds[0];

      const activeRoundId =
        openRound?.status === 'ACTIVE'
          ? openRound.id
          : undefined;

      const finalizedRoundId =
        openRound?.status === 'FINALIZED'
          ? openRound.id
          : undefined;

      const state =
        await readLockedFreshSquadReauctionEligibility(
          tx,
          auctionId,
          finalizedRoundId,
          activeRoundId,
        );

      if (
        state.auctionId !== auctionId ||
        (
          activeRoundId === undefined
            ? state.activeState !== null
            : state.activeState?.roundId !== activeRoundId
        )
      ) {
        throw new ConflictException(
          'Reauction declaration state mismatch.',
        );
      }

      const plan =
        planVerifiedReauctionSquadDeclaration(
          state,
          { auctionId, teamId },
        );

      const owner = await tx.auctionTeam.findFirst({
        where: {
          id: teamId,
          auctionId,
        },
        select: {
          id: true,
          auctionId: true,
          ownerUserId: true,
          squadCompletedAt: true,
          squadCompletionSource: true,
        },
      });

      if (
        !owner ||
        owner.id !== teamId ||
        owner.auctionId !== auctionId ||
        owner.ownerUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Reauction declaration requires the current team owner.',
        );
      }

      if (
        owner.squadCompletedAt !== null ||
        owner.squadCompletionSource !== null
      ) {
        throw new ConflictException(
          'Team completion is already persisted.',
        );
      }

      assertAuthority(
        authenticated, actor, auctionId, teamId,
      );


      const completedAt = new Date();

      const updated = await tx.auctionTeam.updateMany({
        where: {
          id: teamId,
          auctionId,
          ownerUserId: actor.userId,
          squadCompletedAt: null,
          squadCompletionSource: null,
          remainingPurse: plan.remainingPurse,
        },
        data: {
          squadCompletedAt: completedAt,
          squadCompletionSource: 'DECLARE',
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Reauction squad state changed during declaration.',
        );
      }

      const verified =
        await readLockedFreshSquadReauctionEligibility(
          tx,
          auctionId,
          finalizedRoundId,
          activeRoundId,
        );

      const persistedRounds = await tx.reauctionRound.findMany({
        where: {
          auctionId,
          status: {
            in: ['DRAFT', 'FINALIZED', 'ACTIVE'],
          },
        },
        select: {
          id: true,
          auctionId: true,
          status: true,
        },
        take: 2,
      });

      if (
        persistedRounds.length !== rounds.length ||
        persistedRounds.some((round, index) =>
          round.id !== rounds[index]?.id ||
          round.auctionId !== auctionId ||
          round.status !== rounds[index]?.status
        )
      ) {
        throw new ConflictException(
          'Open reauction round changed during declaration.',
        );
      }

      const serializeQueue = (queue: unknown) =>
        JSON.stringify(queue, (_key, value) =>
          typeof value === 'bigint'
            ? { bigint: value.toString() }
            : value,
        );

      if (
        finalizedRoundId !== undefined &&
        (
          !Array.isArray(state.finalizedQueue) ||
          state.finalizedQueue.length === 0 ||
          !Array.isArray(verified.finalizedQueue) ||
          serializeQueue(state.finalizedQueue) !==
            serializeQueue(verified.finalizedQueue)
        )
      ) {
        throw new ConflictException(
          'Finalized reauction queue changed during declaration.',
        );
      }

      const verifiedTeam = verified.trustedTeams.find(
        team => team.teamId === teamId,
      );

      if (
        verified.auctionId !== auctionId ||
        verified.totalTeamCount !== plan.totalTeams ||
        verified.completedTeamCount !== plan.completedAfter ||
        !verifiedTeam ||
        verifiedTeam.completed !== true ||
        verifiedTeam.currentSquadSize !== plan.squadSize ||
        verifiedTeam.currentOverseasPlayers !== plan.overseasPlayers ||
        verifiedTeam.remainingPurse !== plan.remainingPurse ||
        (
          activeRoundId === undefined
            ? verified.activeState !== null
            : verified.activeState?.roundId !== activeRoundId
        )
      ) {
        throw new ConflictException(
          'Persisted reauction completion verification failed.',
        );
      }

      assertAuthority(
        authenticated, actor, auctionId, teamId,
      );

      if (plan.allTeamsCompleted) {
        if (finalizedRoundId !== undefined) {
          await finishLockedReauctionQueueForReview(
            tx,
            {
              auctionId,
              roundId: finalizedRoundId,
              allowUnstartedFinalized: true,
            },
            async () => {
              const terminal =
                await readLockedFreshSquadReauctionEligibility(
                  tx, auctionId,
                );

              const previousTeams = new Map(
                verified.trustedTeams.map(
                  team => [team.teamId, team] as const,
                ),
              );

              if (
                terminal.auctionId !== auctionId ||
                terminal.totalTeamCount !== verified.totalTeamCount ||
                terminal.completedTeamCount !== verified.totalTeamCount ||
                terminal.activeState !== null ||
                terminal.finalizedQueue.length !== 0 ||
                terminal.trustedTeams.length !== previousTeams.size ||
                new Set(
                  terminal.trustedTeams.map(team => team.teamId),
                ).size !== previousTeams.size ||
                terminal.trustedTeams.some(team => {
                  const previous = previousTeams.get(team.teamId);

                  return (
                    !previous ||
                    !previous.completed ||
                    !team.completed ||
                    previous.remainingPurse !== team.remainingPurse ||
                    previous.currentSquadSize !== team.currentSquadSize ||
                    previous.currentOverseasPlayers !==
                      team.currentOverseasPlayers
                  );
                })
              ) {
                throw new ConflictException(
                  'Terminal reauction accounting mismatch.',
                );
              }

              assertAuthority(
                authenticated, actor, auctionId, teamId,
              );
            },
          );
        } else if (activeRoundId === undefined) {
          if (openRound?.status === 'DRAFT') {
            await cancelCompletedSquadsDraft(
              tx, auctionId, openRound.id,
            );

            assertAuthority(
              authenticated, actor, auctionId, teamId,
            );
          }
          await enterLockedReauctionFinalReview(
            tx,
            auctionId,
          );
        } else if (
          !verified.activeState ||
          verified.activeState.leadingTeamId !== null ||
          verified.activeState.highestBid !== null ||
          verified.activeState.liveAttemptId !==
            state.activeState?.liveAttemptId ||
          verified.activeState.auctionPlayerId !==
            state.activeState?.auctionPlayerId
        ) {
          throw new ConflictException(
            'Final-team outstanding settlement mismatch.',
          );
        }
      }

      assertAuthority(
        authenticated, actor, auctionId, teamId,
      );

      return Object.freeze({
        auctionId,
        teamId,
        squadCompleted: true as const,
        squadCompletedAt: completedAt.toISOString(),
        squadCompletionSource: 'DECLARE' as const,
        squadSize: plan.squadSize,
        overseasCount: plan.overseasPlayers,
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 15000,
    },
  );
}

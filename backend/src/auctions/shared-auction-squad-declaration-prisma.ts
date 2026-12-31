import {
  enterFreshSquadFinalReview,
} from './shared-auction-final-review-prisma.js';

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
  readOfficialFreshSquadDeclarationState,
} from './shared-auction-squad-declaration-state.js';

import {
  assertSquadCompletionAllowed,
} from './shared-auction-squad-completion.policy.js';

function assertDeclarationAuthority(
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
      'Squad declaration authority is invalid or expired.',
    );
  }
}

/**
 * Internal owner-authorized declaration transaction.
 *
 * Uses existing BID ownership authorization.
 * Does not place bids or grant new permissions.
 *
 * Completion is permanent and cannot be reversed.
 *
 * Official Fresh Squad only until other formats
 * receive their own trusted state adapters.
 */
export async function declareAuthorizedFreshSquadComplete(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  teamId: string,
) {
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

      assertDeclarationAuthority(
        authenticated,
        actor,
        auctionId,
        teamId,
      );

      const state =
        await readOfficialFreshSquadDeclarationState(
          tx,
          auctionId,
          teamId,
        );

      if (
        state.auctionId !== auctionId ||
        state.teamId !== teamId ||
        state.ownerUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Squad declaration requires the current team owner.',
        );
      }

      assertSquadCompletionAllowed(
        {
          squadSize: state.squadSize,
          minimumSquadSize: state.minimumSquadSize,
          maximumSquadSize: state.maximumSquadSize,
          mandatoryCompositionSatisfied:
            state.mandatoryCompositionSatisfied,
          hasUnresolvedLeadingBid:
            state.hasOutstandingLeadingBid,
          hasUnresolvedRtmObligation:
            state.hasOutstandingRtmObligation,
          // The trusted reader rejects previously
          // completed or inconsistent team state.
          alreadyCompleted: false,
        },
        'DECLARE',
      );

      assertDeclarationAuthority(
        authenticated,
        actor,
        auctionId,
        teamId,
      );

      const completedAt = new Date();

      const updated = await tx.auctionTeam.updateMany({
        where: {
          id: teamId,
          auctionId,
          ownerUserId: actor.userId,
          squadCompletedAt: null,
          squadCompletionSource: null,
        },
        data: {
          squadCompletedAt: completedAt,
          squadCompletionSource: 'DECLARE',
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Squad completion state changed during declaration.',
        );
      }

      assertDeclarationAuthority(
        authenticated,
        actor,
        auctionId,
        teamId,
      );

      await enterFreshSquadFinalReview(
        tx,
        auctionId,
        { kind: 'LIVE' },
      );

      assertDeclarationAuthority(
        authenticated,
        actor,
        auctionId,
        teamId,
      );

      return Object.freeze({
        auctionId,
        teamId,
        squadCompleted: true as const,
        squadCompletedAt: completedAt.toISOString(),
        squadCompletionSource: 'DECLARE' as const,
        squadSize: state.squadSize,
        overseasCount: state.overseasCount,
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 15000,
    },
  );
}

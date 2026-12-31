import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  configureSessionTransaction,
  SESSION_TRANSACTION_OPTIONS,
} from '../auth/session/session-transaction.policy.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  bindFreshSquadDraft,
  type FreshSquadDraftBindingInput,
} from './fresh-squad-draft-binding.js';

function assertFreshAuthority(
  actor: LockedAuctionActor,
  authenticated: AuthenticatedSession,
): void {
  const now = Date.now();

  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new UnauthorizedException(
      'Invalid authentication credentials.',
    );
  }

  if (actor.emailVerified !== true) {
    throw new ForbiddenException(
      'Email verification is required to create an auction.',
    );
  }
}

/**
 * Internal secure Fresh Squad creation entry point.
 *
 * Authentication evidence must originate exclusively from
 * AuthenticatedSessionService.requireActiveSession().
 *
 * No public endpoint, initialization or activation.
 */
export async function createAuthorizedFreshSquadDraft(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  input: FreshSquadDraftBindingInput,
) {
  return prisma.$transaction(
    async tx => {
      await configureSessionTransaction(tx);

      const actor = await lockAndValidateAuctionActor(
        tx,
        authenticated,
      );

      assertFreshAuthority(actor, authenticated);

      const binding = await bindFreshSquadDraft(
        tx,
        input,
      );

      assertFreshAuthority(actor, authenticated);

      const owned = await tx.auction.updateMany({
        where: {
          id: binding.auction.id,
          hostUserId: null,
          mode: 'EXISTING_LEAGUE',
          format: 'FRESH_SQUAD',
          status: 'DRAFT',
          phase: 'IDLE',
          visibility: 'PRIVATE',
          rulebookId: binding.snapshots.rulebookId,
          datasetId: binding.snapshots.datasetId,
          configurationLockedAt: null,
        },
        data: {
          hostUserId: actor.userId,
        },
      });

      if (owned.count !== 1) {
        throw new Error(
          'Fresh Squad host assignment failed.',
        );
      }

      const persisted = await tx.auction.findUnique({
        where: {
          id: binding.auction.id,
        },
        select: {
          id: true,
          hostUserId: true,
          name: true,
          leagueId: true,
          season: true,
          mode: true,
          format: true,
          status: true,
          phase: true,
          visibility: true,
          rulebookId: true,
          datasetId: true,
          leagueRulesId: true,
          queueMode: true,
          excludedPlayerIds: true,
          configurationLockedAt: true,
        },
      });

      if (
        !persisted ||
        persisted.id !== binding.auction.id ||
        persisted.hostUserId !== actor.userId ||
        persisted.name !== binding.auction.name ||
        persisted.leagueId !== binding.auction.leagueId ||
        persisted.season !== binding.auction.season ||
        persisted.mode !== 'EXISTING_LEAGUE' ||
        persisted.format !== 'FRESH_SQUAD' ||
        persisted.status !== 'DRAFT' ||
        persisted.phase !== 'IDLE' ||
        persisted.visibility !== 'PRIVATE' ||
        persisted.rulebookId !== binding.snapshots.rulebookId ||
        persisted.datasetId !== binding.snapshots.datasetId ||
        persisted.leagueRulesId !== null ||
        persisted.queueMode !== null ||
        persisted.excludedPlayerIds !== null ||
        persisted.configurationLockedAt !== null
      ) {
        throw new Error(
          'Persisted secure Fresh Squad draft mismatch.',
        );
      }

      assertFreshAuthority(actor, authenticated);

      return Object.freeze({
        auction: Object.freeze(persisted),
        snapshots: binding.snapshots,
      });
    },
    {
      ...SESSION_TRANSACTION_OPTIONS,
      isolationLevel: 'Serializable',
    },
  );
}

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  loadTrustedFreshSquadConfiguration,
} from './fresh-squad-configuration-prisma.js';

import {
  initializeAuthorizedFreshSquadDraft,
} from './fresh-squad-secure-initialization.js';

/**
 * Internal application entry point.
 *
 * The existing initialization authority authenticates
 * the actor and locks the parent auction before calling
 * this configuration loader.
 *
 * Configuration locking and initialization writes share
 * the same Serializable transaction.
 *
 * No public route or activation is introduced.
 */
export async function initializePersistentFreshSquadDraft(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return initializeAuthorizedFreshSquadDraft(
    prisma,
    authenticated,
    auctionId,
    async (
      tx: Prisma.TransactionClient,
      lockedAuctionId: string,
    ) => {
      if (lockedAuctionId !== auctionId) {
        throw new Error(
          'Configuration auction identity mismatch.',
        );
      }

      const rows = await tx.$queryRaw<
        Array<{ id: string }>
      >`
        SELECT "id"
        FROM public."Auction"
        WHERE "id" = ${lockedAuctionId}::uuid
        FOR UPDATE
      `;

      if (
        rows.length !== 1 ||
        rows[0]?.id !== lockedAuctionId
      ) {
        throw new Error(
          'Configuration auction unavailable.',
        );
      }

      const auction = await tx.auction.findUnique({
        where: { id: lockedAuctionId },
        select: {
          id: true,
          hostUserId: true,
          format: true,
          mode: true,
          status: true,
          phase: true,
          configurationLockedAt: true,
        },
      });

      if (
        !auction ||
        auction.id !== lockedAuctionId ||
        auction.hostUserId !==
          authenticated.identity.userId ||
        auction.format !== 'FRESH_SQUAD' ||
        auction.mode !== 'EXISTING_LEAGUE' ||
        auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE' ||
        auction.configurationLockedAt !== null
      ) {
        throw new Error(
          'Configuration cannot be locked.',
        );
      }

      const config =
        await loadTrustedFreshSquadConfiguration(
          tx,
          lockedAuctionId,
        );

      if (!config) {
        throw new Error(
          'Persistent configuration is required.',
        );
      }

      const lockedAt = new Date();

      const result = await tx.auction.updateMany({
        where: {
          id: lockedAuctionId,
          hostUserId:
            authenticated.identity.userId,
          format: 'FRESH_SQUAD',
          mode: 'EXISTING_LEAGUE',
          status: 'DRAFT',
          phase: 'IDLE',
          configurationLockedAt: null,
        },
        data: {
          configurationLockedAt: lockedAt,
        },
      });

      if (result.count !== 1) {
        throw new Error(
          'Configuration lock was not acquired.',
        );
      }

      const persisted = await tx.auction.findUnique({
        where: { id: lockedAuctionId },
        select: {
          configurationLockedAt: true,
        },
      });

      if (
        !persisted?.configurationLockedAt ||
        persisted.configurationLockedAt.getTime() !==
          lockedAt.getTime()
      ) {
        throw new Error(
          'Configuration lock verification failed.',
        );
      }

      return config;
    },
  );
}

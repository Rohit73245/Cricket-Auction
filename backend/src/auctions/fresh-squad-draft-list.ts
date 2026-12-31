import { UnauthorizedException } from '@nestjs/common';

import type { PrismaService } from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

export async function listAuthorizedFreshSquadDrafts(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`
      SELECT set_config('lock_timeout', '3s', true)
    `;

    const actor = await lockAndValidateAuctionActor(
      tx,
      authenticated,
    );

    function requireFreshActor(): void {
      const now = Date.now();

      if (
        actor.userId !== authenticated.identity.userId ||
        actor.sessionId !== authenticated.identity.sessionId ||
        actor.emailVerified !== true ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= now ||
        !Number.isSafeInteger(authenticated.identity.expiresAt) ||
        authenticated.identity.expiresAt <= Math.floor(now / 1000)
      ) {
        throw new UnauthorizedException(
          'Fresh Squad drafts unavailable.',
        );
      }
    }

    requireFreshActor();

    const rows = await tx.auction.findMany({
      where: {
        hostUserId: actor.userId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        visibility: 'PRIVATE',
        status: 'DRAFT',
        phase: 'IDLE',
        rulebookId: { not: null },
        datasetId: { not: null },
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        name: true,
        leagueId: true,
        season: true,
        hostUserId: true,
        format: true,
        mode: true,
        visibility: true,
        status: true,
        phase: true,
        rulebookId: true,
        datasetId: true,
        configurationLockedAt: true,
        queueFinalizedAt: true,
      },
    });

    requireFreshActor();

    return rows.map(row => {
      if (
        row.hostUserId !== actor.userId ||
        row.format !== 'FRESH_SQUAD' ||
        row.mode !== 'EXISTING_LEAGUE' ||
        row.visibility !== 'PRIVATE' ||
        row.status !== 'DRAFT' ||
        row.phase !== 'IDLE' ||
        !row.rulebookId ||
        !row.datasetId ||
        !row.leagueId ||
        !row.season ||
        (row.queueFinalizedAt && !row.configurationLockedAt)
      ) {
        throw new UnauthorizedException(
          'Fresh Squad drafts unavailable.',
        );
      }

      return {
        id: row.id,
        name: row.name,
        leagueId: row.leagueId,
        season: row.season,
        status: 'DRAFT' as const,
        stage: row.queueFinalizedAt
          ? 'FINALIZED' as const
          : row.configurationLockedAt
            ? 'INITIALIZED' as const
            : 'CONFIGURATION' as const,
      };
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

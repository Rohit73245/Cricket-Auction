import { isDeepStrictEqual } from 'node:util';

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
  loadBoundFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  loadTrustedFreshSquadConfiguration,
} from './fresh-squad-configuration-prisma.js';

import {
  buildFreshSquadTeamPlan,
} from './fresh-squad-team-initialization.js';

import {
  buildFreshSquadInitializationPlan,
  type FreshSquadInitializationPlayerRow,
} from './fresh-squad-initialization-plan.js';

import {
  buildFreshSquadFinalizationPlan,
} from './fresh-squad-finalization-plan.js';

function conflict(message: string): never {
  throw new ConflictException(message);
}

function assertFreshAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.permission !== 'START' ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <=
      Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Fresh Squad finalization authority expired.',
    );
  }
}

async function readPlayers(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return tx.auctionPlayer.findMany({
    where: { auctionId },
    orderBy: { queueOrder: 'asc' },
    select: {
      id: true,
      auctionId: true,
      playerId: true,
      queueOrder: true,
      basePrice: true,
      officialSerial: true,
      setNumber: true,
      setCode: true,
      setAssignmentSource: true,
      status: true,
      teamId: true,
      soldPrice: true,
      biddingStartedAt: true,
      biddingEndsAt: true,
      completedAt: true,
    },
  });
}

type PersistedPlayers =
  Awaited<ReturnType<typeof readPlayers>>;

function verifyPlayers(
  auctionId: string,
  actual: PersistedPlayers,
  expected: readonly FreshSquadInitializationPlayerRow[],
): void {
  if (actual.length !== expected.length) {
    conflict('Incomplete Fresh Squad player inventory.');
  }

  const seen = new Set<string>();

  for (let i = 0; i < expected.length; i++) {
    const row = actual[i];

    if (
      row.auctionId !== auctionId ||
      seen.has(row.id) ||
      row.biddingStartedAt !== null ||
      row.biddingEndsAt !== null ||
      row.completedAt !== null
    ) {
      conflict('Invalid Fresh Squad player state.');
    }

    seen.add(row.id);

    const normalized = {
      playerId: row.playerId,
      queueOrder: row.queueOrder,
      basePrice: row.basePrice.toFixed(2),
      officialSerial: row.officialSerial,
      setNumber: row.setNumber,
      setCode: row.setCode,
      setAssignmentSource: row.setAssignmentSource,
      status: row.status,
      teamId: row.teamId,
      soldPrice: row.soldPrice?.toFixed(2) ?? null,
    };

    if (!isDeepStrictEqual(normalized, expected[i])) {
      conflict('Fresh Squad player inventory mismatch.');
    }
  }
}

/**
 * Internal, host-authorized queue finalization.
 *
 * Authentication evidence must come from the existing
 * trusted authentication service.
 *
 * No public route, activation, bidding or timer mutation.
 */
export async function finalizeAuthorizedFreshSquadQueue(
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
        permission: 'START',
      },
    );

    const id = actor.auctionId;

    assertFreshAuthority(authenticated, actor);

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (
      !auction ||
      auction.id !== id ||
      auction.hostUserId !== actor.userId ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt === null ||
      auction.queueFinalizedAt !== null ||
      auction.currentSetNumber !== null ||
      auction.preparationEndsAt !== null
    ) {
      conflict(
        'Fresh Squad queue is unavailable or already finalized.',
      );
    }

    const config =
      await loadTrustedFreshSquadConfiguration(tx, id);

    if (!config) {
      conflict('Missing locked Fresh Squad configuration.');
    }

    const bound =
      await loadBoundFreshSquadSnapshots(tx, id);

    const expectedTeams = buildFreshSquadTeamPlan({
      datasetId: bound.dataset.id,
      teamPurse: bound.rulebook.teamPurse,
      datasetTeams: bound.teams,
      selectedTeamCodes: config.selectedTeamCodes,
    });

    const playerInput = {
      datasetId: bound.dataset.id,
      datasetPlayers: bound.players,
      excludedPlayerIds: config.excludedPlayerIds,
      queueMode: config.queueMode,
    };

    const baseline =
      buildFreshSquadInitializationPlan(playerInput);

    const teams = await tx.auctionTeam.findMany({
      where: { auctionId: id },
    });

    if (teams.length !== expectedTeams.length) {
      conflict('Incomplete Fresh Squad team inventory.');
    }

    const teamByCode = new Map(
      teams.map(team => [team.teamCode, team]),
    );

    for (const expected of expectedTeams) {
      const actual = teamByCode.get(expected.teamCode);

      if (
        !actual ||
        actual.auctionId !== id ||
        actual.teamName !== expected.teamName ||
        actual.totalPurse.toFixed(2) !== expected.totalPurse ||
        actual.remainingPurse.toFixed(2) !==
          expected.remainingPurse ||
        actual.retentionDeduction.toFixed(2) !==
          expected.retentionDeduction ||
        actual.retentionInitializedAt !== null
      ) {
        conflict('Fresh Squad team inventory mismatch.');
      }
    }

    if (
      await tx.bid.count({
        where: { auctionId: id },
      }) !== 0 ||
      await tx.auctionRetainedPlayer.count({
        where: { auctionId: id },
      }) !== 0
    ) {
      conflict('Processed auction inventory cannot be finalized.');
    }

    const before = await readPlayers(tx, id);

    verifyPlayers(id, before, baseline.players);

    const allocations =
      await tx.auctionPlayerAllocation.findMany({
        where: { auctionId: id },
        select: {
          auctionId: true,
          playerId: true,
          allocationType: true,
        },
      });

    const allocationIds = new Set(
      allocations.map(row => row.playerId),
    );

    if (
      allocations.length !== before.length ||
      allocationIds.size !== before.length ||
      allocations.some(
        row =>
          row.auctionId !== id ||
          row.allocationType !== 'AUCTION_POOL',
      ) ||
      before.some(row => !allocationIds.has(row.playerId))
    ) {
      conflict('Fresh Squad allocation inventory mismatch.');
    }

    // Randomness is consumed only after inventory verification.
    assertFreshAuthority(authenticated, actor);

    const finalPlan =
      buildFreshSquadFinalizationPlan(playerInput);

    const count = finalPlan.players.length;

    if (
      count !== before.length ||
      count > Math.floor(2147483647 / 2)
    ) {
      conflict('Invalid finalization inventory size.');
    }

    const beforeByPlayer = new Map(
      before.map(row => [row.playerId, row]),
    );

    const changed = finalPlan.players.some(
      row =>
        beforeByPlayer.get(row.playerId)?.queueOrder !==
          row.queueOrder,
    );

    if (changed) {
      assertFreshAuthority(authenticated, actor);

      // Move existing positions into a disjoint range.
      // This prevents unique-index collisions during swaps.
      const shifted = await tx.auctionPlayer.updateMany({
        where: { auctionId: id },
        data: {
          queueOrder: { increment: count },
        },
      });

      if (shifted.count !== count) {
        conflict('Incomplete temporary queue shift.');
      }

      const rowIds = finalPlan.players.map(row => {
        const persisted = beforeByPlayer.get(row.playerId);

        if (!persisted) {
          conflict('Missing finalization player identity.');
        }

        return persisted.id;
      });

      const positions = finalPlan.players.map(
        row => row.queueOrder,
      );

      assertFreshAuthority(authenticated, actor);

      const updated = await tx.$executeRaw`
        UPDATE public."AuctionPlayer" AS p
        SET
          "queueOrder" = q.position,
          "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM unnest(
          ${rowIds}::uuid[],
          ${positions}::integer[]
        ) AS q(id, position)
        WHERE p."id" = q.id
          AND p."auctionId" = ${id}::uuid
      `;

      if (updated !== count) {
        conflict('Incomplete final queue persistence.');
      }
    }

    const after = await readPlayers(tx, id);

    verifyPlayers(id, after, finalPlan.players);

    for (const row of after) {
      if (
        beforeByPlayer.get(row.playerId)?.id !== row.id
      ) {
        conflict('Finalization replaced player identity.');
      }
    }

    const allocationsAfter =
      await tx.auctionPlayerAllocation.findMany({
        where: { auctionId: id },
        select: {
          auctionId: true,
          playerId: true,
          allocationType: true,
        },
      });

    const sortAllocations = (
      rows: typeof allocations,
    ) => [...rows].sort(
      (a, b) => a.playerId.localeCompare(b.playerId),
    );

    if (!isDeepStrictEqual(
      sortAllocations(allocations),
      sortAllocations(allocationsAfter),
    )) {
      conflict('Finalization changed allocation inventory.');
    }

    assertFreshAuthority(authenticated, actor);

    const finalizedAt = new Date();

    if (
      finalizedAt.getTime() <
      auction.configurationLockedAt.getTime()
    ) {
      conflict('Invalid queue finalization timestamp.');
    }

    const marked = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'DRAFT',
        phase: 'IDLE',
        configurationLockedAt:
          auction.configurationLockedAt,
        queueFinalizedAt: null,
        datasetId: bound.dataset.id,
        rulebookId: bound.rulebook.id,
        queueMode: config.queueMode,
      },
      data: {
        queueFinalizedAt: finalizedAt,
      },
    });

    if (marked.count !== 1) {
      conflict('Queue finalization marker rejected.');
    }

    const persisted = await tx.auction.findUnique({
      where: { id },
      select: {
        hostUserId: true,
        status: true,
        phase: true,
        queueFinalizedAt: true,
        configurationLockedAt: true,
        currentSetNumber: true,
        preparationEndsAt: true,
      },
    });

    if (
      !persisted ||
      persisted.hostUserId !== actor.userId ||
      persisted.status !== 'DRAFT' ||
      persisted.phase !== 'IDLE' ||
      persisted.queueFinalizedAt?.getTime() !==
        finalizedAt.getTime() ||
      persisted.configurationLockedAt?.getTime() !==
        auction.configurationLockedAt.getTime() ||
      persisted.currentSetNumber !== null ||
      persisted.preparationEndsAt !== null
    ) {
      conflict('Finalization marker verification failed.');
    }

    assertFreshAuthority(authenticated, actor);

    return Object.freeze({
      auctionId: id,
      datasetId: bound.dataset.id,
      queueMode: config.queueMode,
      playerCount: count,
      firstSetNumber: finalPlan.firstSetNumber,
      queueFinalizedAt: finalizedAt.toISOString(),
      status: 'DRAFT' as const,
      phase: 'IDLE' as const,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

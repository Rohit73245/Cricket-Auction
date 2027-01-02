import {
  buildFreshSquadActivationTransition,
} from './fresh-squad-activation-transition.js';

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
      'Fresh Squad activation authority expired.',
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
 * Internal host-authorized Fresh Squad activation.
 * Preserves the permanently finalized player queue.
 * Not exposed through HTTP until live support is verified.
 */
export async function activateAuthorizedFreshSquadAuction(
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
      auction.queueFinalizedAt === null ||
      auction.currentSetNumber !== null ||
      auction.preparationEndsAt !== null
    ) {
      conflict(
        'Fresh Squad auction is unavailable or not finalized.',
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
      conflict('Processed auction inventory cannot be activated.');
    }

    const before = await readPlayers(tx, id);

    // Verify inventory without changing finalized order.
    const expectedByPlayer = new Map(
      baseline.players.map(row => [row.playerId, row]),
    );

    if (
      before.length === 0 ||
      before.length !== baseline.players.length
    ) {
      conflict('Incomplete finalized queue.');
    }

    const seenPlayers = new Set<string>();
    let previousSet = 0;

    const expectedInFinalizedOrder = before.map((row, index) => {
      const expected = expectedByPlayer.get(row.playerId);

      if (
        !expected ||
        seenPlayers.has(row.playerId) ||
        row.queueOrder !== index + 1
      ) {
        conflict('Invalid finalized player order.');
      }

      seenPlayers.add(row.playerId);

      if (config.queueMode === 'SET_WISE') {
        if (
          row.setNumber === null ||
          !Number.isSafeInteger(row.setNumber) ||
          row.setNumber <= 0 ||
          row.setNumber < previousSet
        ) {
          conflict('Invalid finalized set order.');
        }

        previousSet = row.setNumber;
      }

      return {
        ...expected,
        queueOrder: index + 1,
      };
    });

    verifyPlayers(id, before, expectedInFinalizedOrder);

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


    assertFreshAuthority(authenticated, actor);

    const first = before[0];

    if (!first || first.queueOrder !== 1) {
      conflict('Missing first finalized player.');
    }

    const {
      now,
      setWise,
      phase,
      currentSetNumber,
      preparationEndsAt,
      biddingEndsAt,
    } = buildFreshSquadActivationTransition(
      config.queueMode,
      first.setNumber,
      new Date(),
    );

    assertFreshAuthority(authenticated, actor);

    // Enter ACTIVE/IDLE before activating the first player or setting final phase.
    // All mutations execute within this single Serializable transaction.
    const activated = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'DRAFT',
        phase: 'IDLE',
        configurationLockedAt: auction.configurationLockedAt,
        queueFinalizedAt: auction.queueFinalizedAt,
        currentSetNumber: null,
        preparationEndsAt: null,
      },
      data: {
        status: 'ACTIVE',
      },
    });

    if (activated.count !== 1) {
      conflict('Fresh Squad activation state changed.');
    }

    if (!setWise) {
      const playerUpdate = await tx.auctionPlayer.updateMany({
        where: {
          id: first.id,
          auctionId: id,
          queueOrder: 1,
          status: 'QUEUED',
          teamId: null,
          soldPrice: null,
          biddingStartedAt: null,
          biddingEndsAt: null,
          completedAt: null,
        },
        data: {
          status: 'LIVE',
          biddingStartedAt: now,
          biddingEndsAt,
        },
      });

      if (playerUpdate.count !== 1) {
        conflict('First player activation failed.');
      }
    }

    assertFreshAuthority(authenticated, actor);

    const updated = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'ACTIVE',
        phase: 'IDLE',
        configurationLockedAt: auction.configurationLockedAt,
        queueFinalizedAt: auction.queueFinalizedAt,
        currentSetNumber: null,
        preparationEndsAt: null,
      },
      data: {
        phase,
        currentSetNumber,
        preparationEndsAt,
      },
    });

    if (updated.count !== 1) {
      conflict('Fresh Squad activation phase transition failed.');
    }

    assertFreshAuthority(authenticated, actor);

    return Object.freeze({
      auctionId: id,
      datasetId: bound.dataset.id,
      rulebookId: bound.rulebook.id,
      queueMode: config.queueMode,
      status: 'ACTIVE' as const,
      phase,
      currentSetNumber,
      preparationEndsAt:
        preparationEndsAt?.toISOString() ?? null,
      livePlayerId: setWise ? null : first.id,
      biddingEndsAt:
        biddingEndsAt?.toISOString() ?? null,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

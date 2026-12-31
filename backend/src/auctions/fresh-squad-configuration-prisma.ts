import {
  ForbiddenException,
  ConflictException,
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
  parseFreshSquadConfiguration,
  type FreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import {
  buildFreshSquadPlayerPool,
} from './fresh-squad-player-pool.policy.js';

type BoundSnapshots = Awaited<
  ReturnType<typeof loadBoundFreshSquadSnapshots>
>;

function conflict(): never {
  throw new ConflictException(
    'Fresh Squad configuration is unavailable or locked.',
  );
}

function assertFreshAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
): void {
  const now = Date.now();

  if (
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
      'Fresh Squad configuration authority expired.',
    );
  }
}

/**
 * Validate configuration against the immutable,
 * digest-verified dataset already bound to the auction.
 */
function validateBoundConfiguration(
  config: FreshSquadConfiguration,
  snapshots: BoundSnapshots,
): FreshSquadConfiguration {
  const availableTeams = new Set(
    snapshots.teams.map(team => team.teamCode),
  );

  for (const teamCode of config.selectedTeamCodes) {
    if (!availableTeams.has(teamCode)) {
      throw new Error(
        'Selected team is outside the bound dataset.',
      );
    }
  }

  buildFreshSquadPlayerPool({
    datasetId: snapshots.dataset.id,
    datasetPlayers: snapshots.players,
    excludedPlayerIds: config.excludedPlayerIds,
  });

  return config;
}

async function readConfigurationRow(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  const row = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      hostUserId: true,
      format: true,
      mode: true,
      status: true,
      phase: true,
      selectedTeams: true,
      excludedPlayerIds: true,
      queueMode: true,
      configurationLockedAt: true,
    },
  });

  if (
    !row ||
    row.id !== auctionId ||
    row.hostUserId === null ||
    row.format !== 'FRESH_SQUAD' ||
    row.mode !== 'EXISTING_LEAGUE' ||
    row.status !== 'DRAFT' ||
    row.phase !== 'IDLE'
  ) {
    return null;
  }

  return row;
}

/**
 * Internal trusted loader.
 *
 * Caller must already hold the parent auction lock
 * and have established transactional authorization.
 *
 * No request-supplied configuration is accepted.
 */
export async function loadTrustedFreshSquadConfiguration(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<FreshSquadConfiguration | null> {
  const row = await readConfigurationRow(tx, auctionId);

  if (
    !row ||
    row.selectedTeams === null ||
    row.excludedPlayerIds === null ||
    row.queueMode === null
  ) {
    return null;
  }

  const config = parseFreshSquadConfiguration({
    selectedTeamCodes: row.selectedTeams,
    excludedPlayerIds: row.excludedPlayerIds,
    queueMode: row.queueMode,
  });

  const snapshots = await loadBoundFreshSquadSnapshots(
    tx,
    auctionId,
  );

  return validateBoundConfiguration(
    config,
    snapshots,
  );
}

/**
 * Internal configuration mutation service.
 *
 * Lock order is inherited from the existing
 * transactional authorization implementation.
 *
 * Configuration remains editable only before
 * initialization and before permanent locking.
 */
export async function saveAuthorizedFreshSquadConfiguration(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  input: unknown,
): Promise<FreshSquadConfiguration> {
  const config = parseFreshSquadConfiguration(input);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId,
        permission: 'CONFIGURE',
      },
    );

    const id = actor.auctionId;

    const row = await readConfigurationRow(tx, id);

    if (
      !row ||
      row.hostUserId !== actor.userId ||
      row.configurationLockedAt !== null
    ) {
      conflict();
    }

    const teamCount = await tx.auctionTeam.count({
      where: { auctionId: id },
    });

    const playerCount = await tx.auctionPlayer.count({
      where: { auctionId: id },
    });

    const bidCount = await tx.bid.count({
      where: { auctionId: id },
    });

    const retainedCount =
      await tx.auctionRetainedPlayer.count({
        where: { auctionId: id },
      });

    const allocationCount =
      await tx.auctionPlayerAllocation.count({
        where: { auctionId: id },
      });

    if (
      allocationCount !== 0 ||
      teamCount !== 0 ||
      playerCount !== 0 ||
      bidCount !== 0 ||
      retainedCount !== 0
    ) {
      conflict();
    }

    const snapshots =
      await loadBoundFreshSquadSnapshots(tx, id);

    validateBoundConfiguration(config, snapshots);

    assertFreshAuthority(authenticated, actor);

    const updated = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'FRESH_SQUAD',
        mode: 'EXISTING_LEAGUE',
        status: 'DRAFT',
        phase: 'IDLE',
        configurationLockedAt: null,
        rulebookId: snapshots.rulebook.id,
        datasetId: snapshots.dataset.id,
      },
      data: {
        selectedTeams: [...config.selectedTeamCodes],
        excludedPlayerIds: [...config.excludedPlayerIds],
        queueMode: config.queueMode,
      },
    });

    if (updated.count !== 1) {
      conflict();
    }

    const persisted =
      await readConfigurationRow(tx, id);

    if (
      !persisted ||
      persisted.hostUserId !== actor.userId ||
      persisted.configurationLockedAt !== null
    ) {
      conflict();
    }

    const result = parseFreshSquadConfiguration({
      selectedTeamCodes: persisted.selectedTeams,
      excludedPlayerIds: persisted.excludedPlayerIds,
      queueMode: persisted.queueMode,
    });

    if (
      JSON.stringify(result) !== JSON.stringify(config)
    ) {
      throw new Error(
        'Persisted configuration verification failed.',
      );
    }

    assertFreshAuthority(authenticated, actor);

    return result;
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 10000,
  });
}

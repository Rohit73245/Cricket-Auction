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
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  assertFinalReviewClosureWindow,
  type FinalReviewClosureTrigger,
} from './shared-auction-closure.policy.js';

import {
  readOfficialFreshSquadClosureState,
} from './shared-auction-closure-state.js';

import {
  verifyOfficialFreshSquadClosurePool,
} from './shared-auction-closure-pool.js';

function conflict(reason: string): never {
  throw new ConflictException(
    `Auction closure rejected: ${reason}.`,
  );
}

function forbidden(): never {
  throw new ForbiddenException(
    'Auction closure requires valid host authority.',
  );
}

function validIdentifier(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function assertClosureAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
): void {
  const now = Date.now();

  if (
    actor.permission !== 'CONTROL' ||
    actor.auctionId !== auctionId ||
    actor.teamId !== null ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <=
      Math.floor(now / 1000)
  ) {
    forbidden();
  }
}

interface HostAuthority {
  readonly userId: string;
  readonly assertCurrent: () => void;
}

type TerminalPlayerStatus =
  | 'SOLD'
  | 'UNSOLD'
  | 'NOT_AUCTIONED';

/**
 * Private continuation after acquiring the auction parent lock.
 *
 * All integrity checks, classifications and status transitions
 * execute inside the same serializable transaction.
 *
 * No public routing, scheduler activation or event publication.
 */
async function closeLockedFreshSquadAuction(
  tx: Prisma.TransactionClient,
  auctionId: string,
  authority: HostAuthority | null,
) {
  const trigger: FinalReviewClosureTrigger =
    authority ? 'HOST_REQUEST' : 'AUTOMATIC';

  authority?.assertCurrent();

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId
  ) {
    conflict('auction unavailable');
  }

  if (
    authority &&
    auction.hostUserId !== authority.userId
  ) {
    forbidden();
  }

  if (!validIdentifier(auction.hostUserId)) {
    conflict('missing persisted host identity');
  }

  // Read the server clock only after the parent lock.
  const now = new Date();

  assertFinalReviewClosureWindow(
    auction,
    trigger,
    now,
  );

  const state =
    await readOfficialFreshSquadClosureState(
      tx,
      auctionId,
      trigger,
      now,
    );

  authority?.assertCurrent();

  const pool =
    await verifyOfficialFreshSquadClosurePool(
      tx,
      auctionId,
      trigger,
      now,
    );

  authority?.assertCurrent();

  if (
    state.auctionId !== auctionId ||
    pool.auctionId !== auctionId ||
    state.datasetId !== auction.datasetId ||
    pool.datasetId !== auction.datasetId ||
    state.rulebookId !== auction.rulebookId ||
    pool.rulebookId !== auction.rulebookId ||
    pool.queueMode !== auction.queueMode ||
    state.trigger !== trigger ||
    state.finalReviewStartedAt !==
      auction.finalReviewStartedAt?.toISOString() ||
    state.finalReviewEndsAt !==
      auction.finalReviewEndsAt?.toISOString() ||
    state.totalPlayerCount !== pool.playerCount ||
    pool.expectedPlayerIds.length !== pool.playerCount ||
    new Set(pool.expectedPlayerIds).size !==
      pool.playerCount ||
    state.totalTeamCount < 2 ||
    state.squads.length !== state.totalTeamCount
  ) {
    conflict('inconsistent verified closure state');
  }

  const expectedStatuses = new Map<
    string,
    TerminalPlayerStatus
  >();

  const dispositions = [
    ['SOLD', state.soldPlayerIds],
    ['UNSOLD', state.unsoldPlayerIds],
    ['NOT_AUCTIONED', state.unpresentedPlayerIds],
  ] as const;

  for (const [status, ids] of dispositions) {
    for (const id of ids) {
      if (
        !validIdentifier(id) ||
        expectedStatuses.has(id)
      ) {
        conflict('duplicate terminal player classification');
      }

      expectedStatuses.set(id, status);
    }
  }

  if (
    expectedStatuses.size === 0 ||
    expectedStatuses.size !== pool.playerCount
  ) {
    conflict('incomplete terminal classifications');
  }

  authority?.assertCurrent();

  if (state.unpresentedPlayerIds.length > 0) {
    const classified =
      await tx.auctionPlayer.updateMany({
        where: {
          auctionId,
          id: {
            in: [...state.unpresentedPlayerIds],
          },
          status: 'QUEUED',
          teamId: null,
          soldPrice: null,
          biddingStartedAt: null,
          biddingEndsAt: null,
          completedAt: null,
        },
        data: {
          status: 'NOT_AUCTIONED',
        },
      });

    if (
      classified.count !==
        state.unpresentedPlayerIds.length
    ) {
      conflict('incomplete unpresented player classification');
    }
  }

  authority?.assertCurrent();

  // Compare-and-set ensures the exact verified parent state
  // is still the state being irreversibly completed.
  const completed = await tx.auction.updateMany({
    where: {
      id: auctionId,
      hostUserId: auction.hostUserId,
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      datasetId: auction.datasetId,
      rulebookId: auction.rulebookId,
      leagueRulesId: null,
      queueMode: auction.queueMode,
      configurationLockedAt:
        auction.configurationLockedAt,
      queueFinalizedAt:
        auction.queueFinalizedAt,
      finalReviewStartedAt:
        auction.finalReviewStartedAt,
      finalReviewEndsAt:
        auction.finalReviewEndsAt,
      currentSetNumber: null,
      preparationEndsAt: null,
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
    },
    data: {
      status: 'COMPLETED',
      phase: 'FINISHED',
    },
  });

  if (completed.count !== 1) {
    conflict('conditional final closure update failed');
  }

  // Verify the persisted parent state before committing.
  const persisted = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !persisted ||
    persisted.id !== auctionId ||
    persisted.status !== 'COMPLETED' ||
    persisted.phase !== 'FINISHED' ||
    persisted.hostUserId !== auction.hostUserId ||
    persisted.format !== 'FRESH_SQUAD' ||
    persisted.mode !== 'EXISTING_LEAGUE' ||
    persisted.datasetId !== state.datasetId ||
    persisted.rulebookId !== state.rulebookId ||
    persisted.queueMode !== auction.queueMode ||
    persisted.configurationLockedAt?.getTime() !==
      auction.configurationLockedAt?.getTime() ||
    persisted.queueFinalizedAt?.getTime() !==
      auction.queueFinalizedAt?.getTime() ||
    persisted.finalReviewStartedAt?.toISOString() !==
      state.finalReviewStartedAt ||
    persisted.finalReviewEndsAt?.toISOString() !==
      state.finalReviewEndsAt ||
    persisted.currentSetNumber !== null ||
    persisted.preparationEndsAt !== null ||
    persisted.emergencyPausedAt !== null ||
    persisted.emergencyPauseRemainingMs !== null ||
    persisted.emergencyPausePhase !== null ||
    persisted.emergencyPausePlayerId !== null
  ) {
    conflict('persisted auction closure verification failed');
  }

  const finalPlayers =
    await tx.auctionPlayer.findMany({
      where: { auctionId },
      select: {
        id: true,
        auctionId: true,
        playerId: true,
        status: true,
        teamId: true,
        soldPrice: true,
        biddingStartedAt: true,
        biddingEndsAt: true,
        completedAt: true,
      },
    });

  if (finalPlayers.length !== pool.playerCount) {
    conflict('persisted final inventory count mismatch');
  }

  const seen = new Set<string>();

  const expectedPlayerIds =
    new Set(pool.expectedPlayerIds);

  const seenPlayerIds = new Set<string>();

  for (const row of finalPlayers) {
    if (
      row.auctionId !== auctionId ||
      seen.has(row.id) ||
      seenPlayerIds.has(row.playerId) ||
      !expectedPlayerIds.has(row.playerId) ||
      !expectedStatuses.has(row.id) ||
      expectedStatuses.get(row.id) !== row.status
    ) {
      conflict('persisted final player classification mismatch');
    }

    if (
      row.status === 'NOT_AUCTIONED' &&
      (
        row.teamId !== null ||
        row.soldPrice !== null ||
        row.biddingStartedAt !== null ||
        row.biddingEndsAt !== null ||
        row.completedAt !== null
      )
    ) {
      conflict('unpresented player acquired auction history');
    }

    seen.add(row.id);
    seenPlayerIds.add(row.playerId);
  }

  authority?.assertCurrent();

  return Object.freeze({
    auctionId,
    trigger,
    status: 'COMPLETED' as const,
    phase: 'FINISHED' as const,
    finalReviewStartedAt:
      state.finalReviewStartedAt,
    finalReviewEndsAt:
      state.finalReviewEndsAt,
    totalTeamCount: state.totalTeamCount,
    totalPlayerCount: state.totalPlayerCount,
    soldCount: state.soldPlayerIds.length,
    unsoldCount: state.unsoldPlayerIds.length,
    notAuctionedCount:
      state.unpresentedPlayerIds.length,
  });
}

/**
 * Internal host-authorized closure entry point.
 *
 * Uses the existing CONTROL authorization, which obtains
 * the parent lock after locking and validating the actor.
 */
type LockedClosure<T> = (
  tx: Prisma.TransactionClient,
  auctionId: string,
  authority: HostAuthority | null,
) => Promise<T>;

async function runAuthorizedClosure<T>(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  continuation: LockedClosure<T>,
): Promise<T> {
  if (!isValidUserId(auctionId)) {
    forbidden();
  }

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId: id,
        permission: 'CONTROL',
      },
    );

    const assertCurrent = () =>
      assertClosureAuthority(
        authenticated,
        actor,
        id,
      );

    assertCurrent();

    return continuation(
      tx,
      id,
      {
        userId: actor.userId,
        assertCurrent,
      },
    );
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

/**
 * Trusted internal automatic closure entry point.
 *
 * Never expose this method through an HTTP/WebSocket request.
 * It does not require a connected host or a fabricated session.
 * The persisted 60-second deadline is enforced under the lock.
 *
 * Scheduler registration remains intentionally disabled.
 */
async function runExpiredClosure<T>(
  prisma: Pick<PrismaClient, '$transaction'>,
  auctionId: string,
  continuation: LockedClosure<T>,
): Promise<T> {
  if (!isValidUserId(auctionId)) {
    conflict('invalid automatic closure auction identity');
  }

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const locked = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      SELECT "id"
      FROM public."Auction"
      WHERE "id" = ${id}::uuid
      FOR UPDATE
    `;

    if (
      locked.length !== 1 ||
      locked[0]?.id !== id
    ) {
      conflict('automatic closure parent lock unavailable');
    }

    return continuation(
      tx,
      id,
      null,
    );
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}


/**
 * Recover an already committed closure without changing any
 * auction, player, team, bid or review timestamp.
 *
 * This acknowledges persisted completion. It deliberately does
 * not claim to reconstruct the original closure trigger or
 * rerun the original complete integrity audit.
 */
async function closeOrRecoverLockedFreshSquadAuction(
  tx: Prisma.TransactionClient,
  auctionId: string,
  authority: HostAuthority | null,
) {
  authority?.assertCurrent();

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (!auction || auction.id !== auctionId) {
    conflict('auction unavailable');
  }

  if (
    authority &&
    auction.hostUserId !== authority.userId
  ) {
    forbidden();
  }

  if (
    auction.status !== 'COMPLETED' &&
    auction.phase !== 'FINISHED'
  ) {
    const result = await closeLockedFreshSquadAuction(
      tx,
      auctionId,
      authority,
    );

    return Object.freeze({
      kind: 'CLOSED' as const,
      result,
    });
  }

  if (
    auction.status !== 'COMPLETED' ||
    auction.phase !== 'FINISHED' ||
    !validIdentifier(auction.hostUserId) ||
    (
      auction.queueMode !== 'ALL_PLAYERS' &&
      auction.queueMode !== 'SET_WISE'
    )
  ) {
    conflict('invalid persisted terminal lifecycle');
  }

  // Reuse the existing lifecycle timestamp/format checks for
  // the historical review. This projected state is used only
  // for validation and is never written to the database.
  //
  // A host may have closed early, so a previously committed
  // closure does not require the original deadline to expire.
  assertFinalReviewClosureWindow(
    {
      ...auction,
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
    },
    'HOST_REQUEST',
    new Date(),
  );

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
    select: {
      id: true,
      auctionId: true,
    },
  });

  const teamIds = new Set<string>();

  for (const team of teams) {
    if (
      team.auctionId !== auctionId ||
      !validIdentifier(team.id) ||
      teamIds.has(team.id)
    ) {
      conflict('invalid persisted final team inventory');
    }

    teamIds.add(team.id);
  }

  if (teamIds.size < 2) {
    conflict('incomplete persisted final team inventory');
  }

  authority?.assertCurrent();

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId },
    select: {
      id: true,
      auctionId: true,
      playerId: true,
      status: true,
      teamId: true,
      soldPrice: true,
      biddingStartedAt: true,
      biddingEndsAt: true,
      completedAt: true,
    },
  });

  if (players.length === 0) {
    conflict('empty persisted final player inventory');
  }

  const ids = new Set<string>();
  const playerIds = new Set<string>();

  for (const row of players) {
    if (
      row.auctionId !== auctionId ||
      !validIdentifier(row.id) ||
      !validIdentifier(row.playerId) ||
      ids.has(row.id) ||
      playerIds.has(row.playerId)
    ) {
      conflict('invalid persisted final player inventory');
    }

    ids.add(row.id);
    playerIds.add(row.playerId);

    switch (row.status) {
      case 'SOLD':
        if (
          row.teamId === null ||
          !teamIds.has(row.teamId) ||
          row.soldPrice === null
        ) {
          conflict('invalid persisted sold disposition');
        }
        break;

      case 'UNSOLD':
        if (
          row.teamId !== null ||
          row.soldPrice !== null
        ) {
          conflict('invalid persisted unsold disposition');
        }
        break;

      case 'NOT_AUCTIONED':
        if (
          row.teamId !== null ||
          row.soldPrice !== null ||
          row.biddingStartedAt !== null ||
          row.biddingEndsAt !== null ||
          row.completedAt !== null
        ) {
          conflict('unpresented player acquired auction history');
        }
        break;

      default:
        conflict('unresolved persisted final player disposition');
    }
  }

  authority?.assertCurrent();

  return Object.freeze({
    kind: 'ALREADY_COMPLETED' as const,
    auctionId,
    status: 'COMPLETED' as const,
    phase: 'FINISHED' as const,
    finalReviewStartedAt:
      auction.finalReviewStartedAt!.toISOString(),
    finalReviewEndsAt:
      auction.finalReviewEndsAt!.toISOString(),
  });
}

/**
 * Preserve the original strict entry points and their
 * existing rejection behavior for completed auctions.
 */
export async function closeAuthorizedFreshSquadAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return runAuthorizedClosure(
    prisma,
    authenticated,
    auctionId,
    closeLockedFreshSquadAuction,
  );
}

export async function closeExpiredFreshSquadAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  auctionId: string,
) {
  return runExpiredClosure(
    prisma,
    auctionId,
    closeLockedFreshSquadAuction,
  );
}

/**
 * Recovery-aware internal entry points.
 * Existing authorization, parent locking and isolation
 * requirements remain identical.
 */
export async function closeOrRecoverAuthorizedFreshSquadAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return runAuthorizedClosure(
    prisma,
    authenticated,
    auctionId,
    closeOrRecoverLockedFreshSquadAuction,
  );
}

export async function closeOrRecoverExpiredFreshSquadAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  auctionId: string,
) {
  return runExpiredClosure(
    prisma,
    auctionId,
    closeOrRecoverLockedFreshSquadAuction,
  );
}

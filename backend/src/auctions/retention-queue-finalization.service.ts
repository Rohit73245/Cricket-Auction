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
  loadBoundOfficialRetentionSnapshots,
  loadBoundCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import {
  buildOfficialRetentionDraftPlan,
} from './official-retention-initialization-plan.js';

import {
  resolveFullyCustomisedLiveRules,
} from './fully-customised-live-rules.js';

import {
  inspectRetentionQueueFinalizationReadiness,
  inspectRetentionQueueActivationReadiness,
} from './custom-retention-runtime-integration.js';


import {
  buildFreshSquadActivationTransition,
} from './fresh-squad-activation-transition.js';

import { buildCustomAuctionQueuePlan } from './auction-queue.js';
import {
  loadVerifiedCustomFreshQueueDraft,
} from './fully-customised-fresh-squad-persistence.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RetentionQueueFinalizationResult {
  readonly auctionId: string;
  readonly format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION';
  readonly mode: 'EXISTING_LEAGUE' | 'CUSTOM';
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly participatingTeamCount: number;
  readonly retainedPlayerCount: number;
  readonly queuedPlayerCount: number;
  readonly setCount: number;
  readonly queueFinalizedAt: string;
}

function conflict(message: string): never {
  throw new ConflictException(message);
}

function assertFreshStartAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  expectedAuctionId: string,
): void {
  const now = Date.now();

  if (
    actor.auctionId !== expectedAuctionId ||
    actor.permission !== 'START' ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Queue finalization authority expired or invalid.',
    );
  }
}

async function readDatabaseUtcTimestamp(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ nowMs: bigint }>>`
    SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS "nowMs"
  `;

  if (rows.length !== 1) {
    conflict('Database clock unavailable.');
  }

  const ms = Number(rows[0]!.nowMs);
  if (!Number.isSafeInteger(ms) || ms < 0) {
    conflict('Invalid database clock value.');
  }

  return new Date(ms);
}

function assertNoDuplicateIds(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) {
    conflict(`Duplicate ${label} detected.`);
  }
}

async function assertExclusiveAllocationsAndNoRetainedInQueue(
  tx: Prisma.TransactionClient,
  auctionId: string,
  retainedPlayerIds: readonly string[],
  queuedPlayerIds: readonly string[],
): Promise<void> {
  assertNoDuplicateIds(retainedPlayerIds, 'retained player');
  assertNoDuplicateIds(queuedPlayerIds, 'queued player');

  const retainedSet = new Set(retainedPlayerIds);
  for (const playerId of queuedPlayerIds) {
    if (retainedSet.has(playerId)) {
      conflict('Retained player cannot appear in the auction queue.');
    }
  }

  const allocations = await tx.auctionPlayerAllocation.findMany({
    where: { auctionId },
    select: {
      auctionId: true,
      playerId: true,
      allocationType: true,
    },
  });

  const expected = new Map<string, 'RETAINED' | 'AUCTION_POOL'>();
  for (const playerId of retainedPlayerIds) {
    expected.set(playerId, 'RETAINED');
  }
  for (const playerId of queuedPlayerIds) {
    expected.set(playerId, 'AUCTION_POOL');
  }

  if (allocations.length !== expected.size) {
    conflict('Player allocation inventory does not match retained and queued players.');
  }

  for (const row of allocations) {
    if (
      row.auctionId !== auctionId ||
      expected.get(row.playerId) !== row.allocationType
    ) {
      conflict('Conflicting or invalid player allocation record.');
    }
    expected.delete(row.playerId);
  }

  if (expected.size !== 0) {
    conflict('Missing player allocation records.');
  }
}

function assertContiguousQueueAndBidsEmpty(
  queueMode: 'ALL_PLAYERS' | 'SET_WISE',
  players: readonly {
    id: string;
    auctionId: string;
    playerId: string;
    queueOrder: number;
    status: string;
    setNumber: number | null;
    setCode: string | null;
    teamId: string | null;
    soldPrice: unknown;
    biddingStartedAt: Date | null;
    biddingEndsAt: Date | null;
    completedAt: Date | null;
  }[],
  auctionId: string,
  bidCount: number,
): number {
  if (bidCount !== 0) {
    conflict('Bids already exist; queue cannot be finalized.');
  }

  if (players.length === 0) {
    conflict('Cannot finalize an empty auction player queue.');
  }

  const seenSets = new Set<number>();
  let previousSet = 0;

  for (let i = 0; i < players.length; i++) {
    const p = players[i]!;
    if (
      p.auctionId !== auctionId ||
      p.queueOrder !== i + 1 ||
      p.status !== 'QUEUED' ||
      p.teamId !== null ||
      p.soldPrice !== null ||
      p.biddingStartedAt !== null ||
      p.biddingEndsAt !== null ||
      p.completedAt !== null
    ) {
      conflict('Invalid queued player ordering or lifecycle state.');
    }

    if (queueMode === 'SET_WISE') {
      if (
        p.setNumber === null ||
        !Number.isSafeInteger(p.setNumber) ||
        p.setNumber < 1 ||
        p.setNumber < previousSet ||
        !p.setCode ||
        p.setCode.trim() !== p.setCode
      ) {
        conflict('Invalid SET_WISE queue ordering or set metadata.');
      }
      previousSet = p.setNumber;
      seenSets.add(p.setNumber);
    }
  }

  return queueMode === 'SET_WISE' ? seenSets.size : 0;
}

async function lockQueueFinalizedAt(
  tx: Prisma.TransactionClient,
  auctionId: string,
  expectedLockedAt: Date,
  format: 'FRESH_SQUAD' | 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
  mode: 'EXISTING_LEAGUE' | 'CUSTOM',
  queueMode: 'ALL_PLAYERS' | 'SET_WISE',
): Promise<Date> {
  const now = await readDatabaseUtcTimestamp(tx);
  const finalizedAt =
    now.getTime() < expectedLockedAt.getTime() ? expectedLockedAt : now;

  const updated = await tx.auction.updateMany({
    where: {
      id: auctionId,
      format,
      mode,
      status: 'DRAFT',
      phase: 'IDLE',
      configurationLockedAt: expectedLockedAt,
      queueFinalizedAt: null,
      queueMode,
    },
    data: {
      queueFinalizedAt: finalizedAt,
    },
  });

  if (updated.count !== 1) {
    conflict('Queue already finalized or draft state changed concurrently.');
  }

  const persisted = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      queueFinalizedAt: true,
    },
  });

  if (
    !persisted ||
    persisted.id !== auctionId ||
    persisted.queueFinalizedAt === null ||
    persisted.queueFinalizedAt.getTime() !== finalizedAt.getTime()
  ) {
    conflict('Queue finalization timestamp verification failed.');
  }

  return finalizedAt;
}

/**
 * Host-authorized atomic queue finalization for Official Retention.
 *
 * Preserves ALL mandatory official retained players (no 6-player limit),
 * official remaining purses, official set ordering, and excludes any
 * artificial Additional Released Players set.
 */
export async function finalizeAuthorizedOfficialRetentionQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
): Promise<RetentionQueueFinalizationResult> {
  return executeOfficialRetentionQueueOperation(
    prisma, authenticated, auctionId, 'FINALIZE',
  );
}

export interface RetentionActivationResult<
  F extends 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
  M extends 'EXISTING_LEAGUE' | 'CUSTOM',
> {
  readonly auctionId: string;
  readonly format: F;
  readonly mode: M;
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly status: 'ACTIVE';
  readonly phase: 'SET_PREPARATION' | 'BIDDING';
  readonly currentSetNumber: number | null;
  readonly preparationEndsAt: string | null;
  readonly livePlayerId: string | null;
  readonly biddingEndsAt: string | null;
}

export type OfficialRetentionActivationResult =
  RetentionActivationResult<'OFFICIAL_RETENTION', 'EXISTING_LEAGUE'>;

export type CustomRetentionActivationResult =
  RetentionActivationResult<'CUSTOM_RETENTION', 'EXISTING_LEAGUE' | 'CUSTOM'>;

async function activateFinalizedRetentionQueue<
  F extends 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
  M extends 'EXISTING_LEAGUE' | 'CUSTOM',
>(
  tx: Prisma.TransactionClient,
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  normalizedId: string,
  lockedAt: Date,
  format: F,
  mode: M,
  queueMode: 'ALL_PLAYERS' | 'SET_WISE',
  auction: Prisma.AuctionGetPayload<{
    select: {
      queueFinalizedAt: true;
      currentSetNumber: true;
      preparationEndsAt: true;
      emergencyPausedAt: true;
      emergencyPauseRemainingMs: true;
      emergencyPausePhase: true;
      emergencyPausePlayerId: true;
      finalReviewStartedAt: true;
      finalReviewEndsAt: true;
    };
  }>,
  teams: readonly { squadCompletedAt: Date | null }[],
  players: readonly {
    id: string;
    queueOrder: number;
    setNumber: number | null;
  }[],
): Promise<RetentionActivationResult<F, M>> {
  const finalizedAt = auction.queueFinalizedAt;

  if (
    finalizedAt === null ||
    finalizedAt.getTime() < lockedAt.getTime() ||
    auction.currentSetNumber !== null ||
    auction.preparationEndsAt !== null ||
    auction.emergencyPausedAt !== null ||
    auction.emergencyPauseRemainingMs !== null ||
    auction.emergencyPausePhase !== null ||
    auction.emergencyPausePlayerId !== null ||
    auction.finalReviewStartedAt !== null ||
    auction.finalReviewEndsAt !== null ||
    teams.some(team => team.squadCompletedAt !== null)
  ) {
    conflict('Retention activation state is invalid.');
  }

  const first = players[0];

  if (!first || first.queueOrder !== 1) {
    conflict('Missing first finalized auction player.');
  }

  const now = await readDatabaseUtcTimestamp(tx);

  if (now.getTime() < finalizedAt.getTime()) {
    conflict('Invalid activation timestamp.');
  }

  const transition = buildFreshSquadActivationTransition(
    queueMode,
    first.setNumber,
    now,
  );

  assertFreshStartAuthority(
    authenticated, actor, normalizedId,
  );

  // Existing retention activation guard requires ACTIVE IDLE
  // and an entirely unprocessed queue for the initial write.
  const activated = await tx.auction.updateMany({
    where: {
      id: normalizedId,
      hostUserId: actor.userId,
      format: format,
      mode: mode,
      status: 'DRAFT',
      phase: 'IDLE',
      configurationLockedAt: lockedAt,
      queueFinalizedAt: finalizedAt,
      queueMode: queueMode,
      currentSetNumber: null,
      preparationEndsAt: null,
      emergencyPausedAt: null,
      emergencyPauseRemainingMs: null,
      emergencyPausePhase: null,
      emergencyPausePlayerId: null,
      finalReviewStartedAt: null,
      finalReviewEndsAt: null,
    },
    data: {
      status: 'ACTIVE',
    },
  });

  if (activated.count !== 1) {
    conflict('Retention activation conflicted.');
  }

  assertFreshStartAuthority(
    authenticated, actor, normalizedId,
  );

  if (!transition.setWise) {
    const started = await tx.auctionPlayer.updateMany({
      where: {
        id: first.id,
        auctionId: normalizedId,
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
        biddingStartedAt: transition.now,
        biddingEndsAt: transition.biddingEndsAt,
      },
    });

    if (started.count !== 1) {
      conflict('First auction player activation conflicted.');
    }
  }

  assertFreshStartAuthority(
    authenticated, actor, normalizedId,
  );

  const progressed = await tx.auction.updateMany({
    where: {
      id: normalizedId,
      hostUserId: actor.userId,
      format: format,
      mode: mode,
      status: 'ACTIVE',
      phase: 'IDLE',
      configurationLockedAt: lockedAt,
      queueFinalizedAt: finalizedAt,
      queueMode: queueMode,
    },
    data: {
      phase: transition.phase,
      currentSetNumber: transition.currentSetNumber,
      preparationEndsAt: transition.preparationEndsAt,
    },
  });

  if (progressed.count !== 1) {
    conflict('Initial auction phase transition conflicted.');
  }

  assertFreshStartAuthority(
    authenticated, actor, normalizedId,
  );

  return Object.freeze({
    auctionId: normalizedId,
    format: format,
    mode: mode,
    queueMode: queueMode,
    status: 'ACTIVE' as const,
    phase: transition.phase,
    currentSetNumber: transition.currentSetNumber,
    preparationEndsAt:
      transition.preparationEndsAt?.toISOString() ?? null,
    livePlayerId: transition.setWise ? null : first.id,
    biddingEndsAt:
      transition.biddingEndsAt?.toISOString() ?? null,
  });
}


/**
 * Internal activation boundary.
 * Public routing remains disabled until live lifecycle verification.
 */
export async function activateAuthorizedOfficialRetentionAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
): Promise<OfficialRetentionActivationResult> {
  return executeOfficialRetentionQueueOperation(
    prisma, authenticated, auctionId, 'ACTIVATE',
  );
}

function executeOfficialRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  operation: 'FINALIZE',
): Promise<RetentionQueueFinalizationResult>;

function executeOfficialRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  operation: 'ACTIVATE',
): Promise<OfficialRetentionActivationResult>;

async function executeOfficialRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  operation: 'FINALIZE' | 'ACTIVATE',
): Promise<RetentionQueueFinalizationResult | OfficialRetentionActivationResult> {
  if (typeof auctionId !== 'string' || !UUID.test(auctionId)) {
    conflict('Invalid auction ID.');
  }
  const normalizedId = auctionId.toLowerCase();

  return prisma.$transaction(
    async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await authorizeAuctionTransaction(tx, authenticated, {
        auctionId: normalizedId,
        permission: 'START',
      });
      assertFreshStartAuthority(authenticated, actor, normalizedId);

      const auction = await tx.auction.findUnique({
        where: { id: normalizedId },
      });

      if (
        !auction ||
        auction.id !== normalizedId ||
        auction.hostUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Queue finalization requires the auction host.',
        );
      }

      if (
        auction.format !== 'OFFICIAL_RETENTION' ||
        auction.mode !== 'EXISTING_LEAGUE' ||
        auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE' ||
        auction.configurationLockedAt === null ||
        (
          operation === 'FINALIZE'
            ? auction.queueFinalizedAt !== null
            : auction.queueFinalizedAt === null
        )
      ) {
        conflict('Official Retention draft is not eligible for queue finalization.');
      }

      const lockedAt = auction.configurationLockedAt;

      const bound = await loadBoundOfficialRetentionSnapshots(tx, normalizedId);
      if (
        bound.auction.id !== normalizedId ||
        bound.rulebook.id !== auction.rulebookId ||
        bound.dataset.id !== auction.datasetId ||
        typeof bound.rulebook.maximumSquadSize !== 'number'
      ) {
        conflict('Official Retention snapshot binding mismatch.');
      }

      const config = parseFreshSquadConfiguration({
        selectedTeamCodes: auction.selectedTeams,
        excludedPlayerIds: auction.excludedPlayerIds,
        queueMode: auction.queueMode,
      });

      const plan = buildOfficialRetentionDraftPlan({
        datasetId: bound.dataset.id,
        teamPurse: bound.rulebook.teamPurse,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        datasetTeams: bound.teams,
        datasetPlayers: bound.players,
        selectedTeamCodes: config.selectedTeamCodes,
        excludedPlayerIds: config.excludedPlayerIds,
        queueMode: config.queueMode,
      });

      const [teams, retained, players, bidCount] = await Promise.all([
        tx.auctionTeam.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionPlayer.findMany({
          where: { auctionId: normalizedId },
          orderBy: { queueOrder: 'asc' },
        }),
        tx.bid.count({ where: { auctionId: normalizedId } }),
      ]);

      const expectedTeamMap = new Map(
        plan.retention.teams.map(t => [t.teamCode, t]),
      );
      if (teams.length !== expectedTeamMap.size || teams.length < 2) {
        conflict('Participating team inventory mismatch.');
      }

      const teamById = new Map(teams.map(t => [t.id, t]));
      for (const team of teams) {
        const expected = expectedTeamMap.get(team.teamCode);
        if (
          !expected ||
          team.totalPurse.toFixed(2) !== expected.totalPurse ||
          team.remainingPurse.toFixed(2) !== expected.remainingPurse ||
          team.retentionDeduction.toFixed(2) !== expected.retentionDeduction ||
          team.retentionPurseAdjustment.toFixed(2) !== '0.00' ||
          team.retentionInitializedAt?.getTime() !== lockedAt.getTime()
        ) {
          conflict('Official Retention team purse or retention state mismatch.');
        }
      }

      // Preserve every official retained player without an artificial cap.
      const expectedRetainedMap = new Map(
        plan.retention.retainedPlayers.map(p => [p.playerId, p]),
      );
      if (retained.length !== expectedRetainedMap.size) {
        conflict('Official retained player count mismatch.');
      }

      for (const row of retained) {
        const expected = expectedRetainedMap.get(row.playerId);
        const team = teamById.get(row.teamId);
        if (
          !expected ||
          !team ||
          team.teamCode !== expected.teamCode ||
          row.salary?.toFixed(2) !== expected.salary ||
          row.purseDeduction?.toFixed(2) !== expected.retentionDeduction ||
          row.retentionSlot !== null
        ) {
          conflict('Official retained player record mismatch.');
        }
      }

      const expectedQueueMap = new Map(
        plan.queue.players.map(p => [p.playerId, p]),
      );
      if (players.length !== expectedQueueMap.size) {
        conflict('Official Retention queue player count mismatch.');
      }

      for (const row of players) {
        const expected = expectedQueueMap.get(row.playerId);
        if (
          !expected ||
          row.basePrice.toFixed(2) !== expected.basePrice ||
          row.queueOrder !== expected.queueOrder ||
          row.officialSerial !== expected.officialSerial ||
          row.setNumber !== expected.setNumber ||
          row.setCode !== expected.setCode ||
          row.setAssignmentSource !== expected.setAssignmentSource
        ) {
          conflict('Official Retention queue ordering or metadata mismatch.');
        }
      }

      const setCount = assertContiguousQueueAndBidsEmpty(
        config.queueMode,
        players,
        normalizedId,
        bidCount,
      );

      await assertExclusiveAllocationsAndNoRetainedInQueue(
        tx,
        normalizedId,
        retained.map(r => r.playerId),
        players.map(p => p.playerId),
      );

      if (operation === 'ACTIVATE') {
        return activateFinalizedRetentionQueue(
          tx, authenticated, actor, normalizedId, lockedAt,
          'OFFICIAL_RETENTION', 'EXISTING_LEAGUE',
          config.queueMode, auction, teams, players,
        );
      }

      const finalizedAt = await lockQueueFinalizedAt(
        tx,
        normalizedId,
        lockedAt,
        'OFFICIAL_RETENTION',
        'EXISTING_LEAGUE',
        config.queueMode,
      );

      assertFreshStartAuthority(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        format: 'OFFICIAL_RETENTION' as const,
        mode: 'EXISTING_LEAGUE' as const,
        queueMode: config.queueMode,
        participatingTeamCount: teams.length,
        retainedPlayerCount: retained.length,
        queuedPlayerCount: players.length,
        setCount,
        queueFinalizedAt: finalizedAt.toISOString(),
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 15000,
    },
  );
}

export async function finalizeAuthorizedExistingLeagueCustomRetentionQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
): Promise<RetentionQueueFinalizationResult> {
  return executeCustomRetentionQueueOperation(
    prisma, authenticated, auctionId, 'EXISTING_LEAGUE', 'FINALIZE',
  );
}

export async function finalizeAuthorizedCustomRetentionQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  groups?: unknown,
): Promise<RetentionQueueFinalizationResult> {
  return executeCustomRetentionQueueOperation(
    prisma, authenticated, auctionId, 'CUSTOM', 'FINALIZE', groups,
  );
}

/**
 * Internal activation for the two Custom Retention modes.
 * Public activation routing remains disabled.
 */
export async function activateAuthorizedCustomRetentionAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  mode: 'EXISTING_LEAGUE' | 'CUSTOM',
): Promise<CustomRetentionActivationResult> {
  return executeCustomRetentionQueueOperation(
    prisma, authenticated, auctionId, mode, 'ACTIVATE',
  );
}

function executeCustomRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  mode: 'EXISTING_LEAGUE' | 'CUSTOM',
  operation: 'FINALIZE',
  groups?: unknown,
): Promise<RetentionQueueFinalizationResult>;

function executeCustomRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  mode: 'EXISTING_LEAGUE' | 'CUSTOM',
  operation: 'ACTIVATE',
): Promise<CustomRetentionActivationResult>;

async function executeCustomRetentionQueueOperation(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  mode: 'EXISTING_LEAGUE' | 'CUSTOM',
  operation: 'FINALIZE' | 'ACTIVATE',
  groups?: unknown,
): Promise<RetentionQueueFinalizationResult | CustomRetentionActivationResult> {
  if (mode !== 'EXISTING_LEAGUE' && mode !== 'CUSTOM') {
    conflict('Unsupported Custom Retention mode.');
  }
  if (typeof auctionId !== 'string' || !UUID.test(auctionId)) {
    conflict('Invalid auction ID.');
  }
  const normalizedId = auctionId.toLowerCase();

  return prisma.$transaction(
    async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await authorizeAuctionTransaction(tx, authenticated, {
        auctionId: normalizedId,
        permission: 'START',
      });
      assertFreshStartAuthority(authenticated, actor, normalizedId);

      const auction = await tx.auction.findUnique({
        where: { id: normalizedId },
      });

      if (
        !auction ||
        auction.id !== normalizedId ||
        auction.hostUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Queue finalization requires the auction host.',
        );
      }

      if (
        auction.format !== 'CUSTOM_RETENTION' ||
        auction.mode !== mode ||
        auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE' ||
        auction.configurationLockedAt === null ||
        (
          operation === 'FINALIZE'
            ? auction.queueFinalizedAt !== null
            : auction.queueFinalizedAt === null
        )
      ) {
        conflict(mode === 'CUSTOM'
          ? 'Fully Customised Custom Retention draft is not eligible for queue finalization.'
          : 'Existing League Custom Retention draft is not eligible for queue finalization.');
      }

      // Fail closed if authoritative live rules are missing or corrupted.
      if (mode === 'CUSTOM') {
        await resolveFullyCustomisedLiveRules(tx, normalizedId);
      } else if (operation === 'ACTIVATE') {
        if (!auction.rulebookId || !auction.datasetId) {
          conflict('Missing bound Existing League snapshots.');
        }

        await loadBoundCustomRetentionSnapshots(tx, normalizedId);
      }

      if (mode === 'CUSTOM' && operation === 'FINALIZE') {
        await persistCustomSetQueue(
          tx, normalizedId, auction.queueMode, groups,
          () => assertFreshStartAuthority(authenticated, actor, normalizedId),
        );
      }

      const lockedAt = auction.configurationLockedAt;
      const readiness = operation === 'FINALIZE'
        ? await inspectRetentionQueueFinalizationReadiness(tx, normalizedId)
        : await inspectRetentionQueueActivationReadiness(tx, normalizedId);

      const [teams, retained, players, bidCount] = await Promise.all([
        tx.auctionTeam.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionPlayer.findMany({
          where: { auctionId: normalizedId },
          orderBy: { queueOrder: 'asc' },
        }),
        tx.bid.count({ where: { auctionId: normalizedId } }),
      ]);

      const selectedTeams = Array.isArray(auction.selectedTeams)
        ? auction.selectedTeams
        : null;

      if (
        (
          mode === 'EXISTING_LEAGUE' &&
          (!selectedTeams || selectedTeams.length !== teams.length)
        ) ||
        (mode === 'CUSTOM' && teams.length < 2) ||
        teams.some(
          t =>
            !t.ownerUserId ||
            t.retentionInitializedAt?.getTime() !== lockedAt.getTime(),
        )
      ) {
        conflict('Participating team ownership or retention initialization mismatch.');
      }

      const setCount = assertContiguousQueueAndBidsEmpty(
        readiness.queueMode,
        players,
        normalizedId,
        bidCount,
      );

      await assertExclusiveAllocationsAndNoRetainedInQueue(
        tx,
        normalizedId,
        retained.map(r => r.playerId),
        players.map(p => p.playerId),
      );

      if (operation === 'ACTIVATE') {
        if (
          readiness.auctionId !== normalizedId ||
          readiness.format !== 'CUSTOM_RETENTION' ||
          readiness.mode !== mode ||
          readiness.queueMode !== auction.queueMode ||
          !selectedTeams ||
          selectedTeams.length !== teams.length ||
          new Set(selectedTeams).size !== teams.length ||
          teams.some(team => !selectedTeams.includes(team.teamCode))
        ) {
          conflict('Custom Retention activation inventory mismatch.');
        }

        return activateFinalizedRetentionQueue(
          tx, authenticated, actor, normalizedId, lockedAt,
          'CUSTOM_RETENTION', mode,
          readiness.queueMode, auction, teams, players,
        );
      }

      const finalizedAt = await lockQueueFinalizedAt(
        tx,
        normalizedId,
        lockedAt,
        'CUSTOM_RETENTION',
        mode,
        readiness.queueMode,
      );

      assertFreshStartAuthority(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        format: 'CUSTOM_RETENTION' as const,
        mode,
        queueMode: readiness.queueMode,
        participatingTeamCount: teams.length,
        retainedPlayerCount: retained.length,
        queuedPlayerCount: players.length,
        setCount,
        queueFinalizedAt: finalizedAt.toISOString(),
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 15000,
    },
  );
}


/** Persist only queue metadata; inventory identities and prices never change. */
async function persistCustomSetQueue(
  tx: Prisma.TransactionClient,
  auctionId: string,
  mode: 'ALL_PLAYERS' | 'SET_WISE' | null,
  groups: unknown,
  assertAuthority: () => void,
): Promise<void> {
  if (mode === 'ALL_PLAYERS') {
    if (
      groups !== undefined &&
      (!Array.isArray(groups) || groups.length !== 0)
    ) conflict('All Players cannot contain sets.');
    return;
  }
  if (mode !== 'SET_WISE') conflict('Missing custom queue mode.');

  const players = await tx.auctionPlayer.findMany({
    where: { auctionId },
    orderBy: { queueOrder: 'asc' },
  });
  const bidCount = await tx.bid.count({ where: { auctionId } });
  assertContiguousQueueAndBidsEmpty('ALL_PLAYERS', players, auctionId, bidCount);
  if (
    players.length > Math.floor(2147483647 / 2) ||
    players.some(p =>
      p.officialSerial !== null || p.setNumber !== null ||
      p.setCode !== null || p.setAssignmentSource !== null
    )
  ) conflict('Invalid provisional custom queue.');

  assertAuthority();
  let plan: ReturnType<typeof buildCustomAuctionQueuePlan>;
  try {
    plan = buildCustomAuctionQueuePlan(mode, players, groups);
  } catch (error) {
    conflict(error instanceof Error ? error.message : 'Invalid custom queue.');
  }

  // Disjoint positions avoid collisions with the existing unique index.
  const count = plan.length;
  const shifted = await tx.auctionPlayer.updateMany({
    where: { auctionId },
    data: { queueOrder: { increment: count } },
  });
  if (shifted.count !== count) conflict('Incomplete custom queue shift.');

  assertAuthority();
  const updated = await tx.$executeRaw`
    UPDATE public."AuctionPlayer" AS p
    SET "queueOrder" = q."queueOrder",
        "setNumber" = q."setNumber",
        "setCode" = q."setCode",
        "setAssignmentSource" = 'CUSTOM_HOST'::public."AuctionSetAssignmentSource",
        "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    FROM jsonb_to_recordset(${JSON.stringify(plan)}::jsonb)
      AS q("playerId" uuid, "queueOrder" integer, "setNumber" integer, "setCode" text)
    WHERE p."auctionId" = ${auctionId}::uuid
      AND p."playerId" = q."playerId"
  `;
  if (updated !== count) conflict('Incomplete custom queue persistence.');

  const after = await tx.auctionPlayer.findMany({
    where: { auctionId },
    orderBy: { queueOrder: 'asc' },
  });
  const ids = new Map(players.map(p => [p.playerId, p.id]));
  if (
    after.length !== count ||
    after.some((p, index) => {
      const expected = plan[index]!;
      return p.playerId !== expected.playerId ||
        p.id !== ids.get(p.playerId) ||
        p.queueOrder !== expected.queueOrder ||
        p.setNumber !== expected.setNumber ||
        p.setCode !== expected.setCode ||
        p.setAssignmentSource !== expected.setAssignmentSource;
    })
  ) conflict('Custom queue persistence verification failed.');
  assertAuthority();
}

/** Internal host-only boundary; does not activate the auction. */
export async function finalizeAuthorizedCustomFreshSquadQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  groups?: unknown,
) {
  if (typeof auctionId !== 'string' || !UUID.test(auctionId)) {
    conflict('Invalid auction ID.');
  }
  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
    const actor = await authorizeAuctionTransaction(tx, authenticated, {
      auctionId: id, permission: 'START',
    });
    const assertAuthority = () => assertFreshStartAuthority(authenticated, actor, id);
    assertAuthority();

    const auction = await tx.auction.findUnique({ where: { id } });
    if (!auction || auction.hostUserId !== actor.userId) {
      throw new ForbiddenException('Queue finalization requires the auction host.');
    }
    if (
      auction.mode !== 'CUSTOM' || auction.format !== 'FRESH_SQUAD' ||
      auction.status !== 'DRAFT' || auction.phase !== 'IDLE' ||
      auction.configurationLockedAt === null || auction.queueFinalizedAt !== null ||
      (auction.queueMode !== 'ALL_PLAYERS' && auction.queueMode !== 'SET_WISE')
    ) conflict('Custom Fresh Squad is not eligible for finalization.');

    const draft = await loadVerifiedCustomFreshQueueDraft(tx, id);
    const teams = await tx.auctionTeam.findMany({ where: { auctionId: id } });
    const selected = auction.selectedTeams;
    if (
      !Array.isArray(selected) || selected.length !== teams.length ||
      new Set(selected).size !== teams.length || teams.length < 2 ||
      teams.some(t =>
        !selected.includes(t.teamCode) || !t.ownerUserId ||
        t.retentionInitializedAt !== null ||
        t.totalPurse.toFixed(2) !== draft.teamPurse ||
        !t.remainingPurse.equals(t.totalPurse) ||
        !t.retentionDeduction.equals(0) || !t.retentionPurseAdjustment.equals(0) ||
        t.squadCompletedAt !== null || t.squadCompletionSource !== null
      )
    ) conflict('Incomplete Fresh Squad team or purse inventory.');

    await persistCustomSetQueue(tx, id, auction.queueMode, groups, assertAuthority);
    const players = await tx.auctionPlayer.findMany({
      where: { auctionId: id },
      orderBy: { queueOrder: 'asc' },
    });
    const bidCount = await tx.bid.count({ where: { auctionId: id } });
    if (
      players.length !== draft.players.length ||
      await tx.auctionRetainedPlayer.count({ where: { auctionId: id } }) !== 0
    ) conflict('Incomplete or retained Fresh Squad inventory.');

    const setCount = assertContiguousQueueAndBidsEmpty(
      auction.queueMode, players, id, bidCount,
    );
    await assertExclusiveAllocationsAndNoRetainedInQueue(
      tx, id, [], players.map(p => p.playerId),
    );
    assertAuthority();
    const finalizedAt = await lockQueueFinalizedAt(
      tx, id, auction.configurationLockedAt, 'FRESH_SQUAD', 'CUSTOM', auction.queueMode,
    );
    assertAuthority();

    return Object.freeze({
      auctionId: id,
      format: 'FRESH_SQUAD' as const,
      mode: 'CUSTOM' as const,
      queueMode: auction.queueMode,
      participatingTeamCount: teams.length,
      retainedPlayerCount: 0,
      queuedPlayerCount: players.length,
      setCount,
      queueFinalizedAt: finalizedAt.toISOString(),
    });
  }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 15000 });
}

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
} from './custom-retention-runtime-integration.js';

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
  format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION',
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
        auction.queueFinalizedAt !== null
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

/**
 * Host-authorized atomic queue finalization for Existing League Custom Retention.
 */
export async function finalizeAuthorizedExistingLeagueCustomRetentionQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
): Promise<RetentionQueueFinalizationResult> {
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
        auction.mode !== 'EXISTING_LEAGUE' ||
        auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE' ||
        auction.configurationLockedAt === null ||
        auction.queueFinalizedAt !== null
      ) {
        conflict('Existing League Custom Retention draft is not eligible for queue finalization.');
      }

      const lockedAt = auction.configurationLockedAt;
      const readiness = await inspectRetentionQueueFinalizationReadiness(
        tx,
        normalizedId,
      );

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
        !selectedTeams ||
        selectedTeams.length !== teams.length ||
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

      const finalizedAt = await lockQueueFinalizedAt(
        tx,
        normalizedId,
        lockedAt,
        'CUSTOM_RETENTION',
        'EXISTING_LEAGUE',
        readiness.queueMode,
      );

      assertFreshStartAuthority(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        format: 'CUSTOM_RETENTION' as const,
        mode: 'EXISTING_LEAGUE' as const,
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

/**
 * Host-authorized atomic queue finalization for Fully Customised Custom Retention.
 * Requires verified authoritative persisted live rules (`minimumSquadSize`, `bidIncrements`).
 */
export async function finalizeAuthorizedCustomRetentionQueue(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
): Promise<RetentionQueueFinalizationResult> {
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
        auction.mode !== 'CUSTOM' ||
        auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE' ||
        auction.configurationLockedAt === null ||
        auction.queueFinalizedAt !== null
      ) {
        conflict('Fully Customised Custom Retention draft is not eligible for queue finalization.');
      }

      // Fail closed if authoritative live rules are missing or corrupted.
      await resolveFullyCustomisedLiveRules(tx, normalizedId);

      const lockedAt = auction.configurationLockedAt;
      const readiness = await inspectRetentionQueueFinalizationReadiness(
        tx,
        normalizedId,
      );

      const [teams, retained, players, bidCount] = await Promise.all([
        tx.auctionTeam.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: normalizedId } }),
        tx.auctionPlayer.findMany({
          where: { auctionId: normalizedId },
          orderBy: { queueOrder: 'asc' },
        }),
        tx.bid.count({ where: { auctionId: normalizedId } }),
      ]);

      if (
        teams.length < 2 ||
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

      const finalizedAt = await lockQueueFinalizedAt(
        tx,
        normalizedId,
        lockedAt,
        'CUSTOM_RETENTION',
        'CUSTOM',
        readiness.queueMode,
      );

      assertFreshStartAuthority(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        format: 'CUSTOM_RETENTION' as const,
        mode: 'CUSTOM' as const,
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

import {
  BadRequestException,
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
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  authorizeAuctionTransaction,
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
  isValidUserId,
} from '../auth/account/account-id.policy.js';

type Client = Pick<PrismaClient, '$transaction'>;
type Tx = Prisma.TransactionClient;

const transactionOptions = {
  isolationLevel: 'Serializable',
  maxWait: 5000,
  timeout: 15000,
} as const;

function conflict(): never {
  throw new ConflictException(
    'Official Retention draft unavailable or inconsistent.',
  );
}

function denied(): never {
  throw new ForbiddenException(
    'Official Retention draft permission denied.',
  );
}

function assertFresh(
  authenticated: AuthenticatedSession,
  actor: LockedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    actor.emailVerified !== true ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) denied();
}

function createInput(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Invalid Official Retention draft.');
  }

  const row = input as Record<string, unknown>;

  if (
    Object.keys(row).sort().join(',') !== 'leagueId,name,season' ||
    typeof row.name !== 'string' ||
    typeof row.leagueId !== 'string' ||
    typeof row.season !== 'string'
  ) {
    throw new BadRequestException('Invalid Official Retention draft.');
  }

  const name = row.name.trim();
  const leagueId = row.leagueId.trim();
  const season = row.season.trim();

  if (
    name.length < 3 || name.length > 40 ||
    !leagueId || leagueId.length > 128 ||
    !season || season.length > 64 ||
    [name, leagueId, season].some(value => value.includes('\0'))
  ) {
    throw new BadRequestException('Invalid draft name or league scope.');
  }

  return { name, leagueId, season };
}

function snapshotResponse(
  bound: Awaited<ReturnType<typeof loadBoundOfficialRetentionSnapshots>>,
) {
  return {
    format: 'OFFICIAL_RETENTION' as const,
    leagueId: bound.rulebook.leagueId,
    season: bound.rulebook.season,
    rulebookId: bound.rulebook.id,
    datasetId: bound.dataset.id,
    rulebookVersion: bound.rulebook.version,
    datasetVersion: bound.dataset.version,
    rulebookDigest: bound.rulebook.contentDigest,
    datasetDigest: bound.dataset.contentDigest,
  };
}

async function writableDraft(
  tx: Tx,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  const actor = await authorizeAuctionTransaction(
    tx, authenticated, {
      auctionId,
      permission: 'CONFIGURE',
    },
  );

  assertFresh(authenticated, actor);

  const auction = await tx.auction.findUnique({
    where: { id: actor.auctionId },
  });

  if (!auction || auction.hostUserId !== actor.userId) denied();

  if (
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'OFFICIAL_RETENTION' ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.configurationLockedAt !== null ||
    auction.queueFinalizedAt !== null
  ) conflict();

  const where = { auctionId: auction.id };

  if (
    await tx.auctionTeam.count({ where }) !== 0 ||
    await tx.auctionPlayer.count({ where }) !== 0 ||
    await tx.auctionRetainedPlayer.count({ where }) !== 0 ||
    await tx.auctionPlayerAllocation.count({ where }) !== 0 ||
    await tx.bid.count({ where }) !== 0
  ) conflict();

  const bound = await loadBoundOfficialRetentionSnapshots(
    tx, auction.id,
  );

  return { actor, auction, bound };
}

/**
 * Bind the latest verified snapshots atomically.
 *
 * The request never supplies snapshot IDs or verification metadata.
 * A latest verified but invalid snapshot fails closed: no fallback.
 */
export async function createAuthorizedOfficialRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  input: unknown,
) {
  const draft = createInput(input);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(
      tx, authenticated,
    );

    assertFresh(authenticated, actor);

    const rulebook = await tx.auctionRulebook.findFirst({
      where: {
        leagueId: draft.leagueId,
        season: draft.season,
        format: 'OFFICIAL_RETENTION',
        verifiedAt: { not: null },
      },
      orderBy: { version: 'desc' },
    });

    const dataset = await tx.auctionDataset.findFirst({
      where: {
        leagueId: draft.leagueId,
        season: draft.season,
        verifiedAt: { not: null },
      },
      orderBy: { version: 'desc' },
    });

    if (
      !rulebook || !dataset ||
      !rulebook.contentDigest ||
      !dataset.contentDigest ||
      !dataset.officialRetentionReady
    ) conflict();

    const auction = await tx.auction.create({
      data: {
        name: draft.name,
        mode: 'EXISTING_LEAGUE',
        format: 'OFFICIAL_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility: 'PRIVATE',
        hostUserId: actor.userId,
        leagueId: draft.leagueId,
        season: draft.season,
        rulebookId: rulebook.id,
        datasetId: dataset.id,
      },
    });

    // Existing canonical digest and format-specific readiness checks.
    const bound = await loadBoundOfficialRetentionSnapshots(
      tx, auction.id,
    );

    assertFresh(authenticated, actor);

    return {
      auctionId: auction.id,
      name: auction.name,
      format: 'OFFICIAL_RETENTION' as const,
      status: auction.status,
      snapshots: snapshotResponse(bound),
    };
  }, transactionOptions);
}

export async function readAuthorizedOfficialRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const { actor, auction, bound } = await writableDraft(
      tx, authenticated, auctionId.toLowerCase(),
    );

    const configuration = auction.queueMode === null
      ? null
      : parseFreshSquadConfiguration({
        selectedTeamCodes: auction.selectedTeams,
        excludedPlayerIds: auction.excludedPlayerIds,
        queueMode: auction.queueMode,
      });

    assertFresh(authenticated, actor);

    return {
      auctionId: auction.id,
      name: auction.name,
      snapshots: snapshotResponse(bound),
      configuration,
      rulebook: {
        currency: bound.rulebook.currency,
        teamPurse: bound.rulebook.teamPurse,
        minimumSquadSize: bound.rulebook.minimumSquadSize,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        maximumOverseasPlayers: bound.rulebook.maximumOverseasPlayers,
      },
      teams: bound.teams.map(team => ({
        teamCode: team.teamCode,
        teamName: team.teamName,
        officialTotalSpent: team.officialTotalSpent,
        officialRemainingPurse: team.officialRemainingPurse,
        officialRetainedCount: team.officialRetainedCount,
      })),
      players: bound.players.map(player => ({
        playerId: player.playerId,
        playerName: player.playerName,
        role: player.role,
        nationality: player.nationality,
        classification: player.classification,
        isOverseas: player.isOverseas,
        officialRetainedTeamCode: player.officialRetainedTeamCode,
        officialSalary: player.officialSalary,
        officialRetentionDeduction: player.officialRetentionDeduction,
        basePrice: player.basePrice,
        isOfficialAuctionListed: player.isOfficialAuctionListed,
        officialSerial: player.officialSerial,
        officialSetNumber: player.officialSetNumber,
        officialSetCode: player.officialSetCode,
      })),
    };
  }, transactionOptions);
}

export async function saveAuthorizedOfficialRetentionConfiguration(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  if (!isValidUserId(auctionId)) denied();

  let configuration: ReturnType<typeof parseFreshSquadConfiguration>;

  try {
    configuration = parseFreshSquadConfiguration(input);
  } catch {
    throw new BadRequestException('Invalid Official Retention configuration.');
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const { actor, auction, bound } = await writableDraft(
      tx, authenticated, auctionId.toLowerCase(),
    );

    if (typeof bound.rulebook.maximumSquadSize !== 'number') conflict();

    try {
      buildOfficialRetentionDraftPlan({
        datasetId: bound.dataset.id,
        teamPurse: bound.rulebook.teamPurse,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        datasetTeams: bound.teams,
        datasetPlayers: bound.players,
        selectedTeamCodes: configuration.selectedTeamCodes,
        excludedPlayerIds: configuration.excludedPlayerIds,
        queueMode: configuration.queueMode,
      });
    } catch {
      throw new BadRequestException(
        'Configuration conflicts with the official retained roster or pool.',
      );
    }

    assertFresh(authenticated, actor);

    const updated = await tx.auction.updateMany({
      where: {
        id: auction.id,
        hostUserId: actor.userId,
        mode: 'EXISTING_LEAGUE',
        format: 'OFFICIAL_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        configurationLockedAt: null,
        queueFinalizedAt: null,
      },
      data: {
        selectedTeams: [...configuration.selectedTeamCodes],
        excludedPlayerIds: [...configuration.excludedPlayerIds],
        queueMode: configuration.queueMode,
      },
    });

    if (updated.count !== 1) conflict();

    assertFresh(authenticated, actor);

    return configuration;
  }, transactionOptions);
}

/**
 * Read-only post-initialization recovery contract for an initialized,
 * locked Official Retention draft.
 *
 * Keeps writable-draft restrictions in `readAuthorizedOfficialRetentionDraft`
 * intact. Authorizes the specific auction using canonical lock ordering
 * (`User -> AuthSession -> Auction`), remains strictly host-only, verifies
 * permanent snapshot bindings and canonical digests, and reconciles every
 * persisted team, retained player, remaining purse, queued player, and
 * allocation record against the official snapshots. Never mutates state.
 */
export async function readAuthorizedInitializedOfficialRetentionState(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const id = auctionId.toLowerCase();

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId: id,
        permission: 'WATCH',
      },
    );

    assertFresh(authenticated, actor);

    const auction = await tx.auction.findUnique({
      where: { id: actor.auctionId },
    });

    if (!auction || auction.hostUserId !== actor.userId) {
      denied();
    }

    if (
      auction.id !== id ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.format !== 'OFFICIAL_RETENTION' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt === null ||
      auction.queueFinalizedAt !== null
    ) {
      conflict();
    }

    const lockedAt = auction.configurationLockedAt;

    const bound = await loadBoundOfficialRetentionSnapshots(
      tx,
      auction.id,
    );

    if (
      bound.auction.id !== auction.id ||
      bound.rulebook.id !== auction.rulebookId ||
      bound.dataset.id !== auction.datasetId ||
      typeof bound.rulebook.maximumSquadSize !== 'number'
    ) {
      conflict();
    }

    let config: ReturnType<typeof parseFreshSquadConfiguration>;
    let plan: ReturnType<typeof buildOfficialRetentionDraftPlan>;

    try {
      config = parseFreshSquadConfiguration({
        selectedTeamCodes: auction.selectedTeams,
        excludedPlayerIds: auction.excludedPlayerIds,
        queueMode: auction.queueMode,
      });

      plan = buildOfficialRetentionDraftPlan({
        datasetId: bound.dataset.id,
        teamPurse: bound.rulebook.teamPurse,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        datasetTeams: bound.teams,
        datasetPlayers: bound.players,
        selectedTeamCodes: config.selectedTeamCodes,
        excludedPlayerIds: config.excludedPlayerIds,
        queueMode: config.queueMode,
      });
    } catch {
      conflict();
    }

    const [teamRows, retainedRows, queueRows, allocationRows] =
      await Promise.all([
        tx.auctionTeam.findMany({ where: { auctionId: id } }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: id } }),
        tx.auctionPlayer.findMany({ where: { auctionId: id } }),
        tx.auctionPlayerAllocation.findMany({ where: { auctionId: id } }),
      ]);

    const expectedTeams = new Map(
      plan.retention.teams.map(team => [team.teamCode, team]),
    );
    const teamById = new Map(teamRows.map(team => [team.id, team]));

    if (
      teamRows.length !== expectedTeams.size ||
      teamById.size !== teamRows.length
    ) {
      conflict();
    }

    for (const team of teamRows) {
      const expected = expectedTeams.get(team.teamCode);

      if (
        !expected ||
        team.auctionId !== id ||
        team.teamName !== expected.teamName ||
        team.totalPurse.toFixed(2) !== expected.totalPurse ||
        team.remainingPurse.toFixed(2) !== expected.remainingPurse ||
        team.retentionDeduction.toFixed(2) !== expected.retentionDeduction ||
        team.retentionPurseAdjustment.toFixed(2) !== '0.00' ||
        team.retentionInitializedAt === null ||
        team.retentionInitializedAt.getTime() !== lockedAt.getTime()
      ) {
        conflict();
      }

      expectedTeams.delete(team.teamCode);
    }

    if (expectedTeams.size !== 0) conflict();

    const sourceById = new Map(
      bound.players.map(player => [player.playerId, player]),
    );

    const expectedRetained = new Map(
      plan.retention.retainedPlayers.map(player => [player.playerId, player]),
    );

    if (retainedRows.length !== expectedRetained.size) conflict();

    const retainedByTeamCode = new Map<
      string,
      Array<{
        playerId: string;
        playerName: string;
        role: (typeof bound.players)[number]['role'];
        nationality: string;
        classification: (typeof bound.players)[number]['classification'];
        isOverseas: boolean;
        officialSalary: string;
        officialRetentionDeduction: string;
      }>
    >();

    for (const row of retainedRows) {
      const expected = expectedRetained.get(row.playerId);
      const source = sourceById.get(row.playerId);
      const team = teamById.get(row.teamId);

      if (
        !expected ||
        !source ||
        !team ||
        row.auctionId !== id ||
        team.teamCode !== expected.teamCode ||
        source.officialRetainedTeamCode !== expected.teamCode ||
        typeof source.isOverseas !== 'boolean' ||
        row.isOverseas !== source.isOverseas ||
        row.classification !== source.classification ||
        row.salary?.toFixed(2) !== expected.salary ||
        row.purseDeduction?.toFixed(2) !== expected.retentionDeduction ||
        row.retentionSlot !== null
      ) {
        conflict();
      }

      const list = retainedByTeamCode.get(team.teamCode) ?? [];
      list.push({
        playerId: row.playerId,
        playerName: source.playerName,
        role: source.role,
        nationality: source.nationality,
        classification: source.classification,
        isOverseas: source.isOverseas,
        officialSalary: expected.salary,
        officialRetentionDeduction: expected.retentionDeduction,
      });
      retainedByTeamCode.set(team.teamCode, list);

      expectedRetained.delete(row.playerId);
    }

    if (expectedRetained.size !== 0) conflict();

    const expectedQueue = new Map(
      plan.queue.players.map(player => [player.playerId, player]),
    );

    if (queueRows.length !== expectedQueue.size) conflict();

    for (const row of queueRows) {
      const expected = expectedQueue.get(row.playerId);

      if (
        !expected ||
        row.auctionId !== id ||
        row.basePrice.toFixed(2) !== expected.basePrice ||
        row.queueOrder !== expected.queueOrder ||
        row.officialSerial !== expected.officialSerial ||
        row.setNumber !== expected.setNumber ||
        row.setCode !== expected.setCode ||
        row.setAssignmentSource !== expected.setAssignmentSource ||
        row.status !== 'QUEUED' ||
        row.teamId !== null ||
        row.soldPrice !== null
      ) {
        conflict();
      }

      expectedQueue.delete(row.playerId);
    }

    if (expectedQueue.size !== 0) conflict();

    const expectedAllocations = new Map<string, string>([
      ...plan.retention.retainedPlayers.map(
        player => [player.playerId, 'RETAINED'] as const,
      ),
      ...plan.queue.players.map(
        player => [player.playerId, 'AUCTION_POOL'] as const,
      ),
    ]);

    if (allocationRows.length !== expectedAllocations.size) conflict();

    for (const row of allocationRows) {
      if (
        row.auctionId !== id ||
        expectedAllocations.get(row.playerId) !== row.allocationType
      ) {
        conflict();
      }

      expectedAllocations.delete(row.playerId);
    }

    if (expectedAllocations.size !== 0) conflict();

    const totalOfficialRetained = bound.players.filter(
      player => player.officialRetainedTeamCode !== null,
    ).length;

    assertFresh(authenticated, actor);

    return {
      auctionId: auction.id,
      name: auction.name,
      format: 'OFFICIAL_RETENTION' as const,
      status: 'DRAFT' as const,
      phase: 'IDLE' as const,
      initialized: true as const,
      configurationLockedAt: lockedAt.toISOString(),
      queueFinalized: false as const,
      snapshots: snapshotResponse(bound),
      configuration: config,
      rulebook: {
        currency: bound.rulebook.currency,
        teamPurse: bound.rulebook.teamPurse,
        minimumSquadSize: bound.rulebook.minimumSquadSize,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        maximumOverseasPlayers: bound.rulebook.maximumOverseasPlayers,
      },
      teams: plan.retention.teams.map(expected => {
        const players = retainedByTeamCode.get(expected.teamCode) ?? [];
        players.sort((a, b) => a.playerName.localeCompare(b.playerName));

        return {
          teamCode: expected.teamCode,
          teamName: expected.teamName,
          officialTotalSpent: expected.retentionDeduction,
          officialRemainingPurse: expected.remainingPurse,
          officialRetainedCount: players.length,
          retainedPlayers: players,
        };
      }),
      retainedPlayerCount: retainedRows.length,
      excludedNonParticipatingRetainedCount:
        totalOfficialRetained - retainedRows.length,
      eligiblePoolCount: queueRows.length,
    };
  }, transactionOptions);
}

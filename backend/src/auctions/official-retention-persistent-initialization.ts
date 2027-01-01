import { ForbiddenException } from '@nestjs/common';

import type { PrismaService } from '../prisma.service.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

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

function reject(reason: string): never {
  throw new Error(`Official Retention initialization rejected: ${reason}`);
}

/**
 * Internal host-authorized draft initialization.
 *
 * No public route, dataset publication, queue finalization
 * or auction activation is introduced.
 */
export async function initializePersistentOfficialRetentionDraft(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      { auctionId, permission: 'INITIALIZE' },
    );

    const id = actor.auctionId;

    function assertFresh(): void {
      const now = Date.now();

      if (
        id !== auctionId.toLowerCase() ||
        actor.permission !== 'INITIALIZE' ||
        actor.emailVerified !== true ||
        actor.userId !== authenticated.identity.userId ||
        actor.sessionId !== authenticated.identity.sessionId ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= now ||
        !Number.isSafeInteger(authenticated.identity.expiresAt) ||
        authenticated.identity.expiresAt <= Math.floor(now / 1000)
      ) {
        throw new ForbiddenException(
          'Official Retention initialization authority expired or invalid.',
        );
      }
    }

    assertFresh();

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (
      !auction ||
      auction.id !== id ||
      auction.hostUserId !== actor.userId ||
      auction.format !== 'OFFICIAL_RETENTION' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt !== null ||
      auction.queueFinalizedAt !== null
    ) {
      return reject('invalid or already initialized draft');
    }

    const config = parseFreshSquadConfiguration({
      selectedTeamCodes: auction.selectedTeams,
      excludedPlayerIds: auction.excludedPlayerIds,
      queueMode: auction.queueMode,
    });

    const counts = await Promise.all([
      tx.auctionTeam.count({ where: { auctionId: id } }),
      tx.auctionPlayer.count({ where: { auctionId: id } }),
      tx.bid.count({ where: { auctionId: id } }),
      tx.auctionRetainedPlayer.count({ where: { auctionId: id } }),
      tx.auctionPlayerAllocation.count({ where: { auctionId: id } }),
    ]);

    if (counts.some(count => count !== 0)) {
      reject('existing initialization inventory');
    }

    const bound = await loadBoundOfficialRetentionSnapshots(tx, id);

    if (
      bound.auction.id !== id ||
      bound.rulebook.id !== auction.rulebookId ||
      bound.dataset.id !== auction.datasetId ||
      typeof bound.rulebook.maximumSquadSize !== 'number'
    ) {
      reject('bound snapshot or squad limit mismatch');
    }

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

    const initializedAt = new Date();

    assertFresh();

    const locked = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'OFFICIAL_RETENTION',
        mode: 'EXISTING_LEAGUE',
        status: 'DRAFT',
        phase: 'IDLE',
        rulebookId: bound.rulebook.id,
        datasetId: bound.dataset.id,
        configurationLockedAt: null,
        queueFinalizedAt: null,
      },
      data: { configurationLockedAt: initializedAt },
    });

    if (locked.count !== 1) {
      reject('configuration lock failed');
    }

    assertFresh();

    const createdTeams = await tx.auctionTeam.createMany({
      data: plan.retention.teams.map(team => ({
        auctionId: id,
        teamCode: team.teamCode,
        teamName: team.teamName,
        totalPurse: team.totalPurse,
        remainingPurse: team.totalPurse,
        retentionDeduction: '0.00',
      })),
    });

    if (createdTeams.count !== plan.retention.teams.length) {
      reject('incomplete participating team creation');
    }

    const initialTeams = await tx.auctionTeam.findMany({
      where: { auctionId: id },
    });

    const teamByCode = new Map(
      initialTeams.map(team => [team.teamCode, team]),
    );

    if (
      initialTeams.length !== plan.retention.teams.length ||
      teamByCode.size !== initialTeams.length
    ) {
      reject('initial team inventory mismatch');
    }

    for (const expected of plan.retention.teams) {
      const actual = teamByCode.get(expected.teamCode);

      if (
        !actual ||
        actual.auctionId !== id ||
        actual.teamName !== expected.teamName ||
        actual.totalPurse.toFixed(2) !== expected.totalPurse ||
        actual.remainingPurse.toFixed(2) !== expected.totalPurse ||
        actual.retentionDeduction.toFixed(2) !== '0.00' ||
        actual.retentionInitializedAt !== null
      ) {
        reject('invalid uninitialized team state');
      }
    }

    const sourceById = new Map(
      bound.players.map(player => [player.playerId, player]),
    );

    const retainedData = plan.retention.retainedPlayers.map(player => {
      const source = sourceById.get(player.playerId);
      const team = teamByCode.get(player.teamCode);

      if (
        !source ||
        !team ||
        source.officialRetainedTeamCode !== player.teamCode ||
        typeof source.isOverseas !== 'boolean'
      ) {
        return reject('invalid official retained player source');
      }

      return {
        auctionId: id,
        teamId: team.id,
        playerId: player.playerId,
        salary: player.salary,
        purseDeduction: player.retentionDeduction,
        classification: source.classification,
        isOverseas: source.isOverseas,
        retentionSlot: null,
      };
    });

    assertFresh();

    if (retainedData.length > 0) {
      const retained = await tx.auctionRetainedPlayer.createMany({
        data: retainedData,
      });

      if (retained.count !== retainedData.length) {
        reject('incomplete official retained roster');
      }
    }

    // The database requires the complete roster to exist before
    // retentionInitializedAt can be assigned.
    for (const team of plan.retention.teams) {
      assertFresh();

      const actual = teamByCode.get(team.teamCode);

      if (!actual) {
        return reject('missing participating team');
      }

      const finalized = await tx.auctionTeam.updateMany({
        where: {
          id: actual.id,
          auctionId: id,
          retentionInitializedAt: null,
          totalPurse: team.totalPurse,
          remainingPurse: team.totalPurse,
          retentionDeduction: '0.00',
        },
        data: {
          remainingPurse: team.remainingPurse,
          retentionDeduction: team.retentionDeduction,
          retentionInitializedAt: initializedAt,
        },
      });

      if (finalized.count !== 1) {
        reject('retention purse finalization failed');
      }
    }

    assertFresh();

    const queued = await tx.auctionPlayer.createMany({
      data: plan.queue.players.map(player => ({
        auctionId: id,
        playerId: player.playerId,
        queueOrder: player.queueOrder,
        basePrice: player.basePrice,
        officialSerial: player.officialSerial,
        setNumber: player.setNumber,
        setCode: player.setCode,
        setAssignmentSource: player.setAssignmentSource,
        status: 'QUEUED',
      })),
    });

    if (queued.count !== plan.queue.playerCount) {
      reject('incomplete official auction queue');
    }

    const finalTeams = await tx.auctionTeam.findMany({
      where: { auctionId: id },
    });

    const expectedTeams = new Map(
      plan.retention.teams.map(team => [team.teamCode, team]),
    );

    for (const team of finalTeams) {
      const expected = expectedTeams.get(team.teamCode);
      const initial = teamByCode.get(team.teamCode);

      if (
        !expected ||
        !initial ||
        team.id !== initial.id ||
        team.auctionId !== id ||
        team.teamName !== expected.teamName ||
        team.totalPurse.toFixed(2) !== expected.totalPurse ||
        team.remainingPurse.toFixed(2) !== expected.remainingPurse ||
        team.retentionDeduction.toFixed(2) !== expected.retentionDeduction ||
        team.retentionInitializedAt?.getTime() !== initializedAt.getTime()
      ) {
        reject('persisted team reconciliation failed');
      }

      expectedTeams.delete(team.teamCode);
    }

    if (expectedTeams.size !== 0) {
      reject('missing finalized participating teams');
    }

    const retainedRows = await tx.auctionRetainedPlayer.findMany({
      where: { auctionId: id },
    });

    const expectedRetained = new Map(
      retainedData.map(row => [row.playerId, row]),
    );

    for (const row of retainedRows) {
      const expected = expectedRetained.get(row.playerId);

      if (
        !expected ||
        row.auctionId !== id ||
        row.teamId !== expected.teamId ||
        row.salary?.toFixed(2) !== expected.salary ||
        row.purseDeduction?.toFixed(2) !== expected.purseDeduction ||
        row.classification !== expected.classification ||
        row.isOverseas !== expected.isOverseas ||
        row.retentionSlot !== null
      ) {
        reject('persisted retained player reconciliation failed');
      }

      expectedRetained.delete(row.playerId);
    }

    if (expectedRetained.size !== 0) {
      reject('missing retained player records');
    }

    const queueRows = await tx.auctionPlayer.findMany({
      where: { auctionId: id },
    });

    const expectedQueue = new Map(
      plan.queue.players.map(row => [row.playerId, row]),
    );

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
        reject('persisted official queue reconciliation failed');
      }

      expectedQueue.delete(row.playerId);
    }

    if (expectedQueue.size !== 0) {
      reject('missing official auction player records');
    }

    // Existing PostgreSQL triggers generate allocation records.
    // Never insert duplicate allocation entries manually.
    const allocations = await tx.auctionPlayerAllocation.findMany({
      where: { auctionId: id },
    });

    const expectedAllocations = new Map<string, string>([
      ...retainedData.map(
        row => [row.playerId, 'RETAINED'] as const,
      ),
      ...plan.queue.players.map(
        row => [row.playerId, 'AUCTION_POOL'] as const,
      ),
    ]);

    if (
      expectedAllocations.size !==
      retainedData.length + plan.queue.playerCount
    ) {
      reject('conflicting player allocations');
    }

    for (const row of allocations) {
      if (
        row.auctionId !== id ||
        expectedAllocations.get(row.playerId) !== row.allocationType
      ) {
        reject('allocation registry reconciliation failed');
      }

      expectedAllocations.delete(row.playerId);
    }

    if (expectedAllocations.size !== 0) {
      reject('missing player allocations');
    }

    const persisted = await tx.auction.findUnique({
      where: { id },
    });

    if (
      !persisted ||
      persisted.hostUserId !== actor.userId ||
      persisted.format !== 'OFFICIAL_RETENTION' ||
      persisted.mode !== 'EXISTING_LEAGUE' ||
      persisted.status !== 'DRAFT' ||
      persisted.phase !== 'IDLE' ||
      persisted.rulebookId !== bound.rulebook.id ||
      persisted.datasetId !== bound.dataset.id ||
      persisted.configurationLockedAt?.getTime() !== initializedAt.getTime() ||
      persisted.queueFinalizedAt !== null
    ) {
      reject('final draft state mismatch');
    }

    const persistedConfig = parseFreshSquadConfiguration({
      selectedTeamCodes: persisted.selectedTeams,
      excludedPlayerIds: persisted.excludedPlayerIds,
      queueMode: persisted.queueMode,
    });

    if (JSON.stringify(config) !== JSON.stringify(persistedConfig)) {
      reject('locked configuration mismatch');
    }

    assertFresh();

    return Object.freeze({
      auctionId: id,
      teamCount: createdTeams.count,
      retainedPlayerCount: retainedRows.length,
      playerCount: queued.count,
      allocationCount: allocations.length,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

import { ForbiddenException } from '@nestjs/common';

import type { PrismaService } from '../prisma.service.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  loadBoundCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import {
  buildExistingLeagueCustomRetentionDraftPlan,
} from './existing-league-custom-retention-initialization-plan.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { isValidUserId } from '../auth/account/account-id.policy.js';

export interface FinalizedExistingLeagueRetentionSelections {
  readonly auctionId: string;
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly rulebookDigest: string;
  readonly datasetDigest: string;
  readonly teams: readonly {
    readonly teamCode: string;
    readonly ownerUserId: string;
    readonly finalized: true;
    readonly revision: number;
    readonly selections: readonly {
      readonly playerId: string;
      readonly salary: string;
    }[];
  }[];
}

/**
 * Internal server dependency only.
 *
 * The eventual ownership/retention workflow must authenticate owner
 * decisions and read finalized records under the same auction lock.
 * Never construct this provider from client or host request data.
 *
 * No production provider or public endpoint is introduced here.
 */
export interface ExistingLeagueRetentionSelectionSource {
  loadFinalized(
    tx: Prisma.TransactionClient,
    binding: Readonly<{
      auctionId: string;
      rulebookId: string;
      datasetId: string;
      rulebookDigest: string;
      datasetDigest: string;
      selectedTeamCodes: readonly string[];
    }>,
  ): Promise<FinalizedExistingLeagueRetentionSelections>;
}

function reject(reason: string): never {
  throw new Error(`Existing League Custom Retention initialization rejected: ${reason}`);
}

/**
 * Internal host-authorized draft initialization.
 *
 * No public route, dataset publication, queue finalization
 * or auction activation is introduced.
 */
export async function initializePersistentExistingLeagueCustomRetentionDraft(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  selectionSource: ExistingLeagueRetentionSelectionSource,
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
          'Existing League Custom Retention initialization authority expired or invalid.',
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
      auction.format !== 'CUSTOM_RETENTION' ||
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

    const bound = await loadBoundCustomRetentionSnapshots(tx, id);

    if (
      bound.auction.id !== id ||
      bound.rulebook.id !== auction.rulebookId ||
      bound.dataset.id !== auction.datasetId ||
      typeof bound.rulebook.maximumSquadSize !== 'number'
    ) {
      reject('bound snapshot or squad limit mismatch');
    }

    if (
      typeof bound.rulebook.contentDigest !== 'string' ||
      typeof bound.dataset.contentDigest !== 'string' ||
      !selectionSource ||
      typeof selectionSource.loadFinalized !== 'function'
    ) {
      reject('missing trusted finalized selection source');
    }

    const binding = Object.freeze({
      auctionId: id,
      rulebookId: bound.rulebook.id,
      datasetId: bound.dataset.id,
      rulebookDigest: bound.rulebook.contentDigest,
      datasetDigest: bound.dataset.contentDigest,
      selectedTeamCodes: Object.freeze([...config.selectedTeamCodes]),
    });

    const decisions = await selectionSource.loadFinalized(tx, binding);

    if (
      !decisions ||
      decisions.auctionId !== binding.auctionId ||
      decisions.rulebookId !== binding.rulebookId ||
      decisions.datasetId !== binding.datasetId ||
      decisions.rulebookDigest !== binding.rulebookDigest ||
      decisions.datasetDigest !== binding.datasetDigest ||
      !Array.isArray(decisions.teams) ||
      decisions.teams.length !== config.selectedTeamCodes.length
    ) {
      reject('finalized selection binding mismatch');
    }

    const ownerByCode = new Map<string, string>();
    const selections: { playerKey: string; teamCode: string }[] = [];
    const salaries: {
      playerId: string;
      teamCode: string;
      salary: string;
    }[] = [];

    for (const decision of decisions.teams) {
      if (
        !decision ||
        !config.selectedTeamCodes.includes(decision.teamCode) ||
        ownerByCode.has(decision.teamCode) ||
        decision.finalized !== true ||
        !Number.isSafeInteger(decision.revision) ||
        decision.revision <= 0 ||
        !isValidUserId(decision.ownerUserId) ||
        decision.ownerUserId !== decision.ownerUserId.toLowerCase() ||
        !Array.isArray(decision.selections)
      ) {
        reject('missing or invalid finalized team decision');
      }

      ownerByCode.set(decision.teamCode, decision.ownerUserId);

      for (const entry of decision.selections) {
        if (!entry || typeof entry.playerId !== 'string') {
          reject('invalid finalized retention selection');
        }

        selections.push({
          playerKey: entry.playerId,
          teamCode: decision.teamCode,
        });
        salaries.push({
          playerId: entry.playerId,
          teamCode: decision.teamCode,
          salary: entry.salary,
        });
      }
    }

    const ownerIds = [...new Set(ownerByCode.values())];

    const owners = await tx.user.findMany({
      where: { id: { in: ownerIds } },
      select: { id: true, emailVerifiedAt: true },
    });

    if (
      owners.length !== ownerIds.length ||
      owners.some(owner =>
        !owner.emailVerifiedAt ||
        owner.emailVerifiedAt.getTime() > Date.now()
      )
    ) {
      reject('invalid participating team owner');
    }

    assertFresh();

    const plan = buildExistingLeagueCustomRetentionDraftPlan({
      policy: bound.rulebook.retentionPolicy,
      rulebook: {
        leagueCode: bound.rulebook.leagueId,
        season: bound.rulebook.season,
        currency: bound.rulebook.currency,
        startingPurse: bound.rulebook.teamPurse,
      },
      eligibility: {
        datasetId: bound.dataset.id,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        datasetTeams: bound.teams,
        datasetPlayers: bound.players,
        participatingTeamCodes: config.selectedTeamCodes,
        retentions: selections,
      },
      salaries,
      excludedPlayerIds: config.excludedPlayerIds,
      queueMode: config.queueMode,
    });

    const initializedAt = new Date();

    assertFresh();

    const locked = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        format: 'CUSTOM_RETENTION',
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
      data: plan.teams.map(team => ({
        auctionId: id,
        teamCode: team.teamCode,
        teamName: team.teamName,
        ownerUserId: ownerByCode.get(team.teamCode)!,
        totalPurse: team.totalPurse,
        remainingPurse: team.totalPurse,
        retentionDeduction: '0.00',
      })),
    });

    if (createdTeams.count !== plan.teams.length) {
      reject('incomplete participating team creation');
    }

    const initialTeams = await tx.auctionTeam.findMany({
      where: { auctionId: id },
    });

    const teamByCode = new Map(
      initialTeams.map(team => [team.teamCode, team]),
    );

    if (
      initialTeams.length !== plan.teams.length ||
      teamByCode.size !== initialTeams.length
    ) {
      reject('initial team inventory mismatch');
    }

    for (const expected of plan.teams) {
      const actual = teamByCode.get(expected.teamCode);

      if (
        !actual ||
        actual.auctionId !== id ||
        actual.teamName !== expected.teamName ||
        actual.ownerUserId !== ownerByCode.get(expected.teamCode) ||
        actual.retentionPurseAdjustment.toFixed(2) !== '0.00' ||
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

    const retainedData = plan.retainedPlayers.map(player => {
      const source = sourceById.get(player.playerId);
      const team = teamByCode.get(player.teamCode);

      if (
        !source ||
        !team ||
        source.historicalTeamCode !== player.teamCode ||
        typeof source.isOverseas !== 'boolean'
      ) {
        return reject('invalid custom retained player source');
      }

      return {
        auctionId: id,
        teamId: team.id,
        playerId: player.playerId,
        salary: player.salary,
        purseDeduction: player.purseDeduction,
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
        reject('incomplete custom retained roster');
      }
    }

    // The database requires the complete roster to exist before
    // retentionInitializedAt can be assigned.
    for (const team of plan.teams) {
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
          retentionPurseAdjustment: team.teamLevelAdjustment,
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
      reject('incomplete custom auction queue');
    }

    const finalTeams = await tx.auctionTeam.findMany({
      where: { auctionId: id },
    });

    const expectedTeams = new Map(
      plan.teams.map(team => [team.teamCode, team]),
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
        team.ownerUserId !== ownerByCode.get(expected.teamCode) ||
        team.retentionPurseAdjustment.toFixed(2) !== expected.teamLevelAdjustment ||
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
        reject('persisted custom queue reconciliation failed');
      }

      expectedQueue.delete(row.playerId);
    }

    if (expectedQueue.size !== 0) {
      reject('missing custom auction player records');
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
      persisted.format !== 'CUSTOM_RETENTION' ||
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

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundCustomRetentionSnapshots,
  loadBoundLiveCustomRetentionSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import {
  buildExistingLeagueCustomRetentionDraftPlan,
} from './existing-league-custom-retention-initialization-plan.js';

import {
  calculateCustomRetentionSlots,
} from './custom-retention-slot-policy.js';

import { createHash } from 'node:crypto';

import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

import {
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import type {
  VerifiedRtmPurchaseContext,
} from './custom-retention-rtm-purchase.js';

type SlotInput =
  Parameters<typeof calculateCustomRetentionSlots>[0];

function reject(reason: string): never {
  throw new Error(`Invalid Existing League RTM origin: ${reason}`);
}

/**
 * Read-only origin reconstruction for an initialized,
 * permanently bound Existing League Custom Retention draft.
 *
 * Caller must already authorize the operation.
 * This function deliberately retains the existing DRAFT-only
 * verified snapshot boundary. It does not activate an auction,
 * accept an RTM action or persist a settlement.
 */
export async function loadExistingLeagueRtmOrigin(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  return reconstructExistingLeagueRtmOrigin(
    tx, auctionId, false,
  );
}

export async function loadExistingLeagueLiveRtmOrigin(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  const origin = await reconstructExistingLeagueRtmOrigin(
    tx, auctionId, true,
  );

  if (!origin.live) reject('missing live origin context');

  return Object.freeze({
    ...origin,
    live: origin.live,
  });
}

async function reconstructExistingLeagueRtmOrigin(
  tx: Prisma.TransactionClient,
  auctionId: string,
  live: boolean,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (
    locked.length !== 1 ||
    locked[0]?.id !== auctionId
  ) reject('parent auction lock');

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'CUSTOM_RETENTION' ||
    auction.configurationLockedAt === null ||
    (live
      ? auction.status !== 'ACTIVE' ||
        auction.phase !== 'BIDDING' ||
        auction.queueFinalizedAt === null
      : auction.status !== 'DRAFT' ||
        auction.phase !== 'IDLE')
  ) reject('invalid initialized origin context');

  if (live) {
    assertSharedAuctionMutationAllowed(auction, 'BIDDING');
  }

  const bound = live
    ? await loadBoundLiveCustomRetentionSnapshots(tx, auctionId)
    : await loadBoundCustomRetentionSnapshots(tx, auctionId);

  if (
    bound.auction.id !== auctionId ||
    bound.rulebook.id !== auction.rulebookId ||
    bound.dataset.id !== auction.datasetId ||
    typeof bound.rulebook.maximumSquadSize !== 'number'
  ) reject('verified snapshot binding');

  const configuration = parseFreshSquadConfiguration({
    selectedTeamCodes: auction.selectedTeams,
    excludedPlayerIds: auction.excludedPlayerIds,
    queueMode: auction.queueMode,
  });

  const [teams, retained, pooled, allocations] =
    await Promise.all([
      tx.auctionTeam.findMany({ where: { auctionId } }),
      tx.auctionRetainedPlayer.findMany({ where: { auctionId } }),
      tx.auctionPlayer.findMany({ where: { auctionId } }),
      tx.auctionPlayerAllocation.findMany({ where: { auctionId } }),
    ]);

  const teamById = new Map(teams.map(team => [team.id, team]));
  const teamByCode = new Map(
    teams.map(team => [team.teamCode, team]),
  );

  if (
    teamByCode.size !== teams.length ||
    teams.length !== configuration.selectedTeamCodes.length ||
    configuration.selectedTeamCodes.some(
      code => !teamByCode.has(code),
    )
  ) reject('participating teams');

  for (const team of teams) {
    if (
      !team.ownerUserId ||
      team.retentionInitializedAt?.getTime() !==
        auction.configurationLockedAt.getTime()
    ) reject('initialization or ownership');
  }

  const selections = retained.map(player => {
    const team = teamById.get(player.teamId);

    if (!team || player.salary === null) {
      reject('retained player materialization');
    }

    return {
      playerKey: player.playerId,
      teamCode: team.teamCode,
    };
  });

  const salaries = retained.map(player => {
    const team = teamById.get(player.teamId);

    if (!team || player.salary === null) {
      reject('retention salary source');
    }

    return {
      playerId: player.playerId,
      teamCode: team.teamCode,
      salary: player.salary.toFixed(2),
    };
  });

  // Reconstruct the original eligible inventory through the
  // existing verified retention initialization planner.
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
      participatingTeamCodes: configuration.selectedTeamCodes,
      retentions: selections,
    },
    salaries,
    excludedPlayerIds: configuration.excludedPlayerIds,
    queueMode: configuration.queueMode,
  });

  const pooledById = new Map(
    pooled.map(player => [player.playerId, player]),
  );

  const retainedById = new Map(
    retained.map(player => [player.playerId, player]),
  );

  const byAllocation = new Map(
    allocations.map(player => [
      player.playerId, player.allocationType,
    ]),
  );

  if (
    pooledById.size !== pooled.length ||
    retainedById.size !== retained.length ||
    byAllocation.size !== allocations.length ||
    plan.queue.players.length !== pooled.length ||
    plan.retainedPlayers.length !== retained.length ||
    allocations.length !== pooled.length + retained.length
  ) reject('materialized inventory completeness');

  for (const entry of plan.queue.players) {
    const actual = pooledById.get(entry.playerId);

    if (
      !actual ||
      actual.basePrice.toFixed(2) !== entry.basePrice ||
      byAllocation.get(entry.playerId) !== 'AUCTION_POOL'
    ) reject('pool provenance mismatch');
  }

  for (const entry of plan.retainedPlayers) {
    const actual = retainedById.get(entry.playerId);

    if (
      !actual ||
      teamById.get(actual.teamId)?.teamCode !== entry.teamCode ||
      actual.classification !== entry.classification ||
      actual.salary?.toFixed(2) !== entry.salary ||
      actual.purseDeduction?.toFixed(2) !== entry.purseDeduction ||
      byAllocation.get(entry.playerId) !== 'RETAINED'
    ) reject('retained provenance mismatch');
  }

  const candidates = new Set([
    ...plan.retainedPlayers.map(player => player.playerId),
    ...plan.queue.players
      .filter(player => player.rtmEligibleFormerTeamCode !== null)
      .map(player => player.playerId),
  ]);

  const previousPlayers: Array<
    SlotInput['previousPlayers'][number]
  > = [];

  for (const player of bound.players) {
    if (!candidates.has(player.playerId)) continue;

    if (!player.historicalTeamCode) {
      reject('previous-team snapshot relationship');
    }

    const classification =
      player.classification === 'CAPPED' &&
      player.isIndianUncapped !== true
        ? 'CAPPED' as const
        : player.classification === 'UNCAPPED' &&
          player.isIndianUncapped === true &&
          player.isOverseas === false
          ? 'INDIAN_UNCAPPED' as const
          : null;

    previousPlayers.push({
      playerKey: player.playerId,
      previousTeamCode: player.historicalTeamCode,
      classification,
    });
  }

  if (previousPlayers.length !== candidates.size) {
    reject('missing bound previous-player inventory');
  }

  const slots: SlotInput = {
    rules: {
      mode: 'EXISTING_LEAGUE',
      maximumSquadSize: bound.rulebook.maximumSquadSize,
    },
    teamCodes: configuration.selectedTeamCodes,
    previousPlayers,
    retentions: selections,
  };

  const computed = calculateCustomRetentionSlots(slots);

  for (const expected of plan.teams) {
    const team = computed.teams.find(
      entry => entry.teamCode === expected.teamCode,
    );

    if (
      !team ||
      team.rtmEntitlementIfFinalized !==
        expected.remainingRtmEntitlement
    ) reject('initial RTM entitlement');
  }

  let liveContext: Readonly<{
    originDigest: string;
    purchaseContext: VerifiedRtmPurchaseContext;
  }> | undefined;

  if (live) {
    if (
      typeof bound.rulebook.contentDigest !== 'string' ||
      typeof bound.dataset.contentDigest !== 'string'
    ) reject('missing verified snapshot digest');

    const state =
      await tx.auctionExistingLeagueRetentionState.findUnique({
        where: { auctionId },
      });

    if (
      !state ||
      !Number.isSafeInteger(state.revision) ||
      state.revision < 1
    ) reject('missing finalized retention state');

    const payload = {
      rulebookId: bound.rulebook.id,
      datasetId: bound.dataset.id,
      rulebookDigest: bound.rulebook.contentDigest,
      datasetDigest: bound.dataset.contentDigest,
      selectedTeamCodes: [...configuration.selectedTeamCodes],
      excludedPlayerIds: [...configuration.excludedPlayerIds],
      queueMode: configuration.queueMode,
    };

    const stateDigest = createHash('sha256')
      .update(canonicalSnapshotJson({
        domain: 'cricket:existing-league-retention-state:v1',
        auctionId,
        revision: state.revision,
        payload,
      }))
      .digest('hex');

    if (
      state.contentDigest !== stateDigest ||
      canonicalSnapshotJson(state.payload) !==
        canonicalSnapshotJson(payload)
    ) reject('finalized state digest mismatch');

    const decisions =
      await tx.auctionExistingLeagueRetentionDecision.findMany({
        where: {
          auctionId,
          draftRevision: state.revision,
        },
        include: { invitation: true },
        orderBy: { teamCode: 'asc' },
      });

    if (
      decisions.length !== teams.length ||
      new Set(decisions.map(d => d.teamCode)).size !== teams.length
    ) reject('incomplete authoritative owner decisions');

    for (const decision of decisions) {
      const team = teamByCode.get(decision.teamCode);
      const invite = decision.invitation;

      if (
        !team ||
        decision.draftDigest !== stateDigest ||
        !/^[0-9a-f]{64}$/.test(decision.contentDigest) ||
        invite.auctionId !== auctionId ||
        invite.teamCode !== team.teamCode ||
        invite.recipientId !== team.ownerUserId ||
        !invite.consumedAt ||
        invite.revokedAt !== null ||
        !Array.isArray(decision.selections)
      ) reject('authoritative decision ownership mismatch');

      const actual = decision.selections.map(value => {
        if (
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          typeof value.playerId !== 'string' ||
          typeof value.salary !== 'string'
        ) reject('invalid stored selection');

        return {
          playerId: value.playerId,
          salary: value.salary,
        };
      }).sort((a, b) =>
        a.playerId.localeCompare(b.playerId),
      );

      const expected = salaries
        .filter(row => row.teamCode === team.teamCode)
        .map(row => ({
          playerId: row.playerId,
          salary: row.salary,
        }))
        .sort((a, b) => a.playerId.localeCompare(b.playerId));

      if (
        canonicalSnapshotJson(actual) !==
        canonicalSnapshotJson(expected)
      ) reject('materialized retention decision mismatch');
    }

    if (
      (bound.rulebook.minimumLocalPlayers ?? 0) > 0 ||
      (bound.rulebook.minimumUnder22Players ?? 0) > 0
    ) reject('unsupported additional squad requirements');

    const rules = normalizeSharedAuctionRules(bound.rulebook);
    const sourceById = new Map(
      bound.players.map(player => [player.playerId, player]),
    );

    const verifiedTeams = plan.teams.map(expected => {
      const team = teamByCode.get(expected.teamCode);

      if (
        !team ||
        !team.ownerUserId ||
        team.totalPurse.toFixed(2) !== expected.totalPurse ||
        team.retentionDeduction.toFixed(2) !==
          expected.retentionDeduction ||
        team.retentionPurseAdjustment.toFixed(2) !==
          expected.teamLevelAdjustment
      ) reject('immutable team finance mismatch');

      return Object.freeze({
        id: team.id,
        teamCode: expected.teamCode,
        ownerUserId: team.ownerUserId,
        totalPurse: expected.totalPurse,
        retentionDeduction: expected.retentionDeduction,
        retentionPurseAdjustment: expected.teamLevelAdjustment,
      });
    });

    const verifiedPool = plan.queue.players.map(expected => {
      const source = sourceById.get(expected.playerId);

      const formerTeam =
        expected.rtmEligibleFormerTeamCode === null
          ? null
          : teamByCode.get(expected.rtmEligibleFormerTeamCode);

      if (
        !source ||
        (
          expected.rtmEligibleFormerTeamCode !== null &&
          !formerTeam
        ) ||
        ![null, true, false].includes(source.isOverseas)
      ) reject('invalid verified pool source');

      return Object.freeze({
        playerId: expected.playerId,
        basePrice: expected.basePrice,
        isOverseas: source.isOverseas,
        formerTeamId: formerTeam?.id ?? null,
      });
    });

    const verifiedRetained = plan.retainedPlayers.map(expected => {
      const team = teamByCode.get(expected.teamCode);
      const source = sourceById.get(expected.playerId);

      if (!team || typeof source?.isOverseas !== 'boolean') {
        reject('invalid verified retained source');
      }

      return Object.freeze({
        playerId: expected.playerId,
        teamId: team.id,
        salary: expected.salary,
        purseDeduction: expected.purseDeduction,
        isOverseas: source.isOverseas,
      });
    });

    const originDigest = createHash('sha256')
      .update(canonicalSnapshotJson({
        domain: 'cricket:existing-league-live-rtm-origin:v1',
        auctionId,
        stateDigest,
        decisions: decisions.map(d => ({
          teamCode: d.teamCode,
          invitationId: d.invitationId,
          contentDigest: d.contentDigest,
        })),
      }))
      .digest('hex');

    const purchaseContext: VerifiedRtmPurchaseContext =
      Object.freeze({
        auctionId,
        mode: 'EXISTING_LEAGUE',
        rules,
        teams: Object.freeze(verifiedTeams),
        pool: Object.freeze(verifiedPool),
        retained: Object.freeze(verifiedRetained),
      });

    liveContext = Object.freeze({
      originDigest,
      purchaseContext,
    });
  }

  return Object.freeze({
    auctionId,
    live: liveContext,
    rulebookId: bound.rulebook.id,
    datasetId: bound.dataset.id,
    slots,
    poolPlayers: Object.freeze(
      plan.queue.players.map(player => Object.freeze({
        playerKey: player.playerId,
        rtmEligibleFormerTeamCode:
          player.rtmEligibleFormerTeamCode,
      })),
    ),
  });
}

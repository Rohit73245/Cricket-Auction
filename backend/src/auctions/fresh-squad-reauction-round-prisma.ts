import { planFreshSquadReauctionProgression } from './fresh-squad-reauction-progression.policy.js';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  aggregateReauctionRequests,
  planNextReauctionRoundNumber,
  planReauctionQueueFinalization,
  planReauctionRequest,
  planReauctionRequestWithdrawal,
  planReauctionRoundTransition,
} from './fresh-squad-reauction-round.policy.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

function requireId(value: string): void {
  if (typeof value !== 'string' || !UUID.test(value)) {
    reject('Invalid reauction identity');
  }
}

/**
 * INTERNAL STAGED PERSISTENCE.
 *
 * These functions are not authorization boundaries.
 * Callers must authenticate and authorize the operation
 * inside the same transaction before invoking them.
 *
 * No controller, gateway or scheduler registration.
 * Database write fences remain enabled.
 */

async function lockAuction(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<void> {
  requireId(auctionId);

  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length !== 1 || rows[0].id !== auctionId) {
    reject('Auction does not exist');
  }
}

async function readInitialEligibility(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  await lockAuction(tx, auctionId);

  // Completed rounds are reconciled by the authoritative
  // eligibility reader. Live and finalized rounds remain
  // unavailable to draft operations.
  const historical = await tx.reauctionRound.count({
    where: {
      auctionId,
      status: { in: ['ACTIVE', 'FINALIZED'] },
    },
  });

  if (historical !== 0) {
    reject('Active or finalized reauction round prevents draft operations');
  }

  const eligibility =
    await readLockedFreshSquadReauctionEligibility(
      tx,
      auctionId,
    );

  if (eligibility.auctionId !== auctionId) {
    reject('Eligibility auction mismatch');
  }

  return eligibility;
}

async function requireDraftRound(
  tx: Prisma.TransactionClient,
  auctionId: string,
  roundId: string,
) {
  requireId(roundId);

  const round = await tx.reauctionRound.findFirst({
    where: { id: roundId, auctionId },
  });

  if (
    !round ||
    round.id !== roundId ||
    round.auctionId !== auctionId ||
    round.status !== 'DRAFT'
  ) {
    reject('Reauction round is not editable');
  }

  if (
    round.finalizedAt !== null ||
    round.startedAt !== null ||
    round.completedAt !== null
  ) {
    reject('Invalid draft round timestamps');
  }

  return round;
}

async function requireTeam(
  tx: Prisma.TransactionClient,
  auctionId: string,
  teamId: string,
) {
  requireId(teamId);

  const team = await tx.auctionTeam.findFirst({
    where: { id: teamId, auctionId },
  });

  if (!team || !team.ownerUserId) {
    reject('Reauction team is unavailable');
  }

  if (
    (team.squadCompletedAt === null) !==
    (team.squadCompletionSource === null)
  ) {
    reject('Invalid squad completion state');
  }

  return team;
}

export async function createLockedReauctionRound(
  tx: Prisma.TransactionClient,
  auctionId: string,
) {
  const eligibility = await readInitialEligibility(
    tx,
    auctionId,
  );

  if (
    eligibility.completedTeamCount >=
    eligibility.totalTeamCount
  ) {
    reject('All squads are complete');
  }

  if (eligibility.eligible.length === 0) {
    reject('No eligible reauction players');
  }

  const rounds = await tx.reauctionRound.findMany({
    where: { auctionId },
    orderBy: { roundNumber: 'asc' },
  });

  if (rounds.some(round =>
    round.status !== 'CANCELLED' &&
    round.status !== 'COMPLETED'
  )) {
    reject('An existing reauction round prevents creation');
  }

  const roundNumber = planNextReauctionRoundNumber(
    rounds.map(round => round.roundNumber),
  );

  return tx.reauctionRound.create({
    data: {
      auctionId,
      roundNumber,
      status: 'DRAFT',
    },
  });
}

export async function requestLockedReauctionPlayer(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    teamId: string;
    auctionPlayerId: string;
  },
) {
  const eligibility = await readInitialEligibility(
    tx,
    input.auctionId,
  );

  const round = await requireDraftRound(
    tx,
    input.auctionId,
    input.roundId,
  );

  const team = await requireTeam(
    tx,
    input.auctionId,
    input.teamId,
  );

  requireId(input.auctionPlayerId);

  const existing = await tx.reauctionRequest.findFirst({
    where: {
      auctionId: input.auctionId,
      roundId: round.id,
      teamId: team.id,
      auctionPlayerId: input.auctionPlayerId,
    },
  });

  if (
    existing &&
    (
      existing.auctionId !== input.auctionId ||
      existing.roundId !== round.id ||
      existing.teamId !== team.id ||
      existing.auctionPlayerId !== input.auctionPlayerId
    )
  ) {
    reject('Persisted request identity mismatch');
  }

  const action = planReauctionRequest({
    state: round.status,
    teamId: team.id,
    auctionPlayerId: input.auctionPlayerId,
    teamCompleted: team.squadCompletedAt !== null,
    existingRequest: existing
      ? {
          auctionPlayerId: existing.auctionPlayerId,
          teamId: existing.teamId,
          withdrawn: existing.withdrawnAt !== null,
        }
      : null,
    eligibility: eligibility.eligible,
  });

  if (action === 'CREATE') {
    return tx.reauctionRequest.create({
      data: {
        auctionId: input.auctionId,
        roundId: round.id,
        teamId: team.id,
        auctionPlayerId: input.auctionPlayerId,
      },
    });
  }

  if (!existing || existing.withdrawnAt === null) {
    reject('Request restoration state changed');
  }

  const result = await tx.reauctionRequest.updateMany({
    where: {
      id: existing.id,
      auctionId: input.auctionId,
      roundId: round.id,
      teamId: team.id,
      withdrawnAt: existing.withdrawnAt,
    },
    data: { withdrawnAt: null },
  });

  if (result.count !== 1) {
    reject('Request restoration conflict');
  }

  return tx.reauctionRequest.findUniqueOrThrow({
    where: { id: existing.id },
  });
}

export async function withdrawLockedReauctionRequest(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    teamId: string;
    requestId: string;
  },
) {
  await readInitialEligibility(tx, input.auctionId);

  const round = await requireDraftRound(
    tx,
    input.auctionId,
    input.roundId,
  );

  const team = await requireTeam(
    tx,
    input.auctionId,
    input.teamId,
  );

  requireId(input.requestId);

  const request = await tx.reauctionRequest.findFirst({
    where: {
      id: input.requestId,
      auctionId: input.auctionId,
      roundId: round.id,
      teamId: team.id,
    },
  });

  if (
    !request ||
    request.id !== input.requestId ||
    request.auctionId !== input.auctionId ||
    request.roundId !== round.id ||
    request.teamId !== team.id
  ) {
    reject('Reauction request unavailable');
  }

  planReauctionRequestWithdrawal({
    state: round.status,
    teamId: team.id,
    request: {
      auctionPlayerId: request.auctionPlayerId,
      teamId: request.teamId,
      withdrawn: request.withdrawnAt !== null,
    },
  });

  const result = await tx.reauctionRequest.updateMany({
    where: {
      id: request.id,
      auctionId: input.auctionId,
      roundId: round.id,
      teamId: team.id,
      withdrawnAt: null,
    },
    data: { withdrawnAt: new Date() },
  });

  if (result.count !== 1) {
    reject('Request withdrawal conflict');
  }

  return tx.reauctionRequest.findUniqueOrThrow({
    where: { id: request.id },
  });
}

export async function readLockedReauctionHostSelection(
  tx: Prisma.TransactionClient,
  auctionId: string,
  roundId: string,
) {
  const eligibility = await readInitialEligibility(
    tx,
    auctionId,
  );

  const round = await requireDraftRound(
    tx,
    auctionId,
    roundId,
  );

  const requests = await tx.reauctionRequest.findMany({
    where: { auctionId, roundId: round.id },
  });

  for (const request of requests) {
    if (
      request.auctionId !== auctionId ||
      request.roundId !== round.id
    ) {
      reject('Persisted request scope mismatch');
    }
  }

  return Object.freeze({
    roundId: round.id,
    eligible: eligibility.eligible,
    requests: aggregateReauctionRequests(
      requests.map(request => ({
        auctionPlayerId: request.auctionPlayerId,
        teamId: request.teamId,
        withdrawn: request.withdrawnAt !== null,
      })),
      eligibility.eligible,
    ),
  });
}

export async function finalizeLockedReauctionRound(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    selectedPlayerIds: readonly string[];
  },
) {
  const eligibility = await readInitialEligibility(
    tx,
    input.auctionId,
  );

  const round = await requireDraftRound(
    tx,
    input.auctionId,
    input.roundId,
  );

  const queue = planReauctionQueueFinalization({
    state: round.status,
    selectedPlayerIds: input.selectedPlayerIds,
    eligibility: eligibility.eligible,
  });

  const existing = await tx.reauctionAttempt.count({
    where: { auctionId: input.auctionId, roundId: round.id },
  });

  if (existing !== 0) {
    reject('Draft round already contains attempts');
  }

  const players = await tx.auctionPlayer.findMany({
    where: {
      auctionId: input.auctionId,
      id: { in: queue.map(item => item.auctionPlayerId) },
      status: 'UNSOLD',
    },
  });

  const byId = new Map(
    players.map(player => [player.id, player]),
  );

  if (
    players.length !== queue.length ||
    byId.size !== queue.length
  ) {
    reject('Reauction player inventory changed');
  }

  const data = queue.map(item => {
    const player = byId.get(item.auctionPlayerId);

    if (
      !player ||
      player.teamId !== null ||
      player.soldPrice !== null ||
      !player.basePrice ||
      !player.basePrice.greaterThan(0)
    ) {
      return reject('Invalid reauction player baseline');
    }

    return {
      auctionId: input.auctionId,
      roundId: round.id,
      auctionPlayerId: item.auctionPlayerId,
      queueOrder: item.queueOrder,
      basePrice: player.basePrice,
      status: 'QUEUED' as const,
    };
  });

  const created = await tx.reauctionAttempt.createMany({
    data,
  });

  if (created.count !== queue.length) {
    reject('Incomplete reauction queue persistence');
  }

  const status = planReauctionRoundTransition(
    round.status,
    'FINALIZE',
  );

  const updated = await tx.reauctionRound.updateMany({
    where: {
      id: round.id,
      auctionId: input.auctionId,
      status: 'DRAFT',
      finalizedAt: null,
      startedAt: null,
      completedAt: null,
    },
    data: {
      status,
      finalizedAt: new Date(),
    },
  });

  if (updated.count !== 1) {
    reject('Reauction finalization conflict');
  }

  return Object.freeze({
    roundId: round.id,
    status: 'FINALIZED' as const,
    queue,
  });
}


/**
 * Internal team-scoped reader.
 * Caller must authorize ownership inside this transaction.
 * Never expose this operation directly to a controller.
 */
export async function readLockedReauctionTeamRequests(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
    teamId: string;
  },
) {
  const eligibility = await readInitialEligibility(
    tx,
    input.auctionId,
  );

  const round = await requireDraftRound(
    tx,
    input.auctionId,
    input.roundId,
  );

  const team = await requireTeam(
    tx,
    input.auctionId,
    input.teamId,
  );

  if (
    team.id !== input.teamId ||
    team.auctionId !== input.auctionId
  ) {
    reject('Reauction team scope mismatch');
  }

  const requests = await tx.reauctionRequest.findMany({
    where: {
      auctionId: input.auctionId,
      roundId: round.id,
      teamId: team.id,
    },
    orderBy: [
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  });

  const eligiblePlayerIds = new Set(
    eligibility.eligible
      .filter(item =>
        item.eligibleTeamIds.includes(team.id),
      )
      .map(item => item.auctionPlayerId),
  );

  const seen = new Set<string>();
  const requestIds = new Set<string>();

  const privateRequests = requests.map(request => {
    requireId(request.id);
    requireId(request.auctionPlayerId);

    if (
      request.auctionId !== input.auctionId ||
      request.roundId !== round.id ||
      request.teamId !== team.id
    ) {
      reject('Private request scope mismatch');
    }

    if (
      seen.has(request.auctionPlayerId) ||
      requestIds.has(request.id)
    ) {
      reject('Duplicate private request');
    }

    seen.add(request.auctionPlayerId);
    requestIds.add(request.id);

    return Object.freeze({
      requestId: request.id,
      auctionPlayerId: request.auctionPlayerId,
      withdrawn: request.withdrawnAt !== null,
      eligible:
        team.squadCompletedAt === null &&
        eligiblePlayerIds.has(request.auctionPlayerId),
    });
  });

  return Object.freeze({
    roundId: round.id,
    teamId: team.id,
    requests: Object.freeze(privateRequests),
  });
}

/**
 * Internal host-controlled draft cancellation.
 * Caller must authorize CONTROL inside this transaction.
 * Finalized queues cannot be cancelled here.
 */
export async function cancelLockedReauctionDraft(
  tx: Prisma.TransactionClient,
  input: {
    auctionId: string;
    roundId: string;
  },
) {
  await readInitialEligibility(tx, input.auctionId);

  const round = await requireDraftRound(
    tx,
    input.auctionId,
    input.roundId,
  );

  const attempts = await tx.reauctionAttempt.count({
    where: {
      auctionId: input.auctionId,
      roundId: round.id,
    },
  });

  if (attempts !== 0) {
    reject('Draft cancellation contains persisted attempts');
  }

  const status = planReauctionRoundTransition(
    round.status,
    'CANCEL',
  );

  const result = await tx.reauctionRound.updateMany({
    where: {
      id: round.id,
      auctionId: input.auctionId,
      status: 'DRAFT',
      finalizedAt: null,
      startedAt: null,
      completedAt: null,
    },
    data: {
      status,
      completedAt: new Date(),
    },
  });

  if (result.count !== 1) {
    reject('Reauction cancellation conflict');
  }

  return Object.freeze({
    roundId: round.id,
    status: 'CANCELLED' as const,
  });
}


/**
 * Staged host-authorized activation.
 * Caller retains the parent transaction and rolls back on failure.
 * Database write fences remain enabled until runtime integration.
 */
export async function startLockedReauctionRound(
  tx: Prisma.TransactionClient,
  input: Readonly<{ auctionId: string; roundId: string }>,
) {
  const { auctionId, roundId } = input;

  requireId(roundId);
  await lockAuction(tx, auctionId);

  const eligibility =
    await readLockedFreshSquadReauctionEligibility(
      tx, auctionId, roundId,
    );

  if (
    eligibility.auctionId !== auctionId ||
    eligibility.completedTeamCount >= eligibility.totalTeamCount
  ) {
    reject('Reauction activation is unavailable');
  }

  const round = await tx.reauctionRound.findFirst({
    where: { id: roundId, auctionId },
  });

  if (
    !round ||
    round.id !== roundId ||
    round.auctionId !== auctionId ||
    round.status !== 'FINALIZED' ||
    !(round.finalizedAt instanceof Date) ||
    !Number.isFinite(round.finalizedAt.getTime()) ||
    round.finalizedAt.getTime() > Date.now() ||
    round.startedAt !== null ||
    round.completedAt !== null
  ) {
    reject('Invalid finalized activation round');
  }

  const queue = eligibility.finalizedQueue;

  if (!queue.length) {
    reject('Verified finalized queue is empty');
  }

  const eligiblePlayers = new Set(
    eligibility.eligible
      .filter(player => player.eligibleTeamIds.length > 0)
      .map(player => player.auctionPlayerId),
  );

  const seenAttempts = new Set<string>();
  const seenPlayers = new Set<string>();

  for (const [index, attempt] of queue.entries()) {
    requireId(attempt.id);
    requireId(attempt.auctionPlayerId);

    if (
      attempt.queueOrder !== index + 1 ||
      attempt.status !== 'QUEUED' ||
      seenAttempts.has(attempt.id) ||
      seenPlayers.has(attempt.auctionPlayerId) ||
      !eligiblePlayers.has(attempt.auctionPlayerId)
    ) {
      reject('Finalized queue is no longer eligible');
    }

    seenAttempts.add(attempt.id);
    seenPlayers.add(attempt.auctionPlayerId);
  }

  const progression = planFreshSquadReauctionProgression({
    roundStatus: 'FINALIZED',
    emergencyPaused: false,
    totalTeams: eligibility.totalTeamCount,
    completedTeams: eligibility.completedTeamCount,
    attempts: queue,
  });

  if (progression.action !== 'ACTIVATE_NEXT') {
    reject('Finalized round cannot activate');
  }

  const first = queue.find(
    attempt => attempt.id === progression.attemptId,
  );

  if (
    !first ||
    first.queueOrder !== progression.queueOrder ||
    first.queueOrder !== 1
  ) {
    reject('Invalid progression activation target');
  }

  const startedAt = new Date();

  const biddingEndsAt = new Date(
    startedAt.getTime() + progression.biddingDurationMs,
  );

  const activated = await tx.reauctionRound.updateMany({
    where: {
      id: roundId,
      auctionId,
      status: 'FINALIZED',
      finalizedAt: round.finalizedAt,
      startedAt: null,
      completedAt: null,
    },
    data: {
      status: 'ACTIVE',
      startedAt,
    },
  });

  if (activated.count !== 1) {
    reject('Concurrent reauction activation');
  }

  const live = await tx.reauctionAttempt.updateMany({
    where: {
      id: first.id,
      auctionId,
      roundId,
      auctionPlayerId: first.auctionPlayerId,
      queueOrder: 1,
      status: 'QUEUED',
      basePrice: first.basePrice,
      teamId: null,
      soldPrice: null,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    },
    data: {
      status: 'LIVE',
      biddingStartedAt: startedAt,
      biddingEndsAt,
    },
  });

  if (live.count !== 1) {
    reject('Concurrent reauction attempt activation');
  }

  return Object.freeze({
    auctionId,
    roundId,
    attemptId: first.id,
    auctionPlayerId: first.auctionPlayerId,
    status: 'ACTIVE' as const,
    biddingStartedAt: startedAt.toISOString(),
    biddingEndsAt: biddingEndsAt.toISOString(),
  });
}

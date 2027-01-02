import type { Prisma } from '../../generated/prisma/client.js';

import type { RtmDecisionState } from './custom-retention-rtm-decision.js';

import {
  captureRtmPause,
  restoreRtmPause,
} from './custom-retention-rtm-pause.policy.js';

import {
  recoverRtmDecision,
  type RtmRecoveryAuction,
} from './custom-retention-rtm-recovery.policy.js';

function reject(reason: string): never {
  throw new Error(`Custom retention runtime preparation rejected: ${reason}`);
}

/**
 * Pure pause/resume & recovery projection for Custom Retention RTM windows.
 *
 * Combines existing `recoverRtmDecision`, `captureRtmPause`, and
 * `restoreRtmPause` helpers without duplicating state-machine math or
 * trusting caller-supplied pause clocks during DB mutations.
 */
export function projectRtmPauseAndRecovery(input: Readonly<{
  auction: RtmRecoveryAuction;
  livePlayerId: string;
  decision: RtmDecisionState;
  nowMs: number;
}>) {
  const recovery = recoverRtmDecision(
    input.auction,
    input.livePlayerId,
    input.decision,
    input.nowMs,
  );

  if (recovery.paused) {
    const pausedAtMs = input.auction.emergencyPausedAt!.getTime();
    const frozen = captureRtmPause(input.decision, pausedAtMs);
    const simulatedResume = restoreRtmPause(
      input.decision,
      frozen,
      input.nowMs,
    );

    return Object.freeze({
      ...recovery,
      canPause: false as const,
      canResume: true as const,
      previewRestoredRevision: simulatedResume.revision,
      previewRestoredDeadlineAtMs: simulatedResume.deadlineAtMs,
    });
  }

  return Object.freeze({
    ...recovery,
    canPause: !recovery.expired,
    canResume: false as const,
    previewRestoredRevision: null,
    previewRestoredDeadlineAtMs: null,
  });
}

export interface QueueFinalizationReadinessReport {
  readonly auctionId: string;
  readonly format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION';
  readonly mode: 'EXISTING_LEAGUE' | 'CUSTOM';
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly participatingTeamCount: number;
  readonly queuedPlayerCount: number;
  readonly setCount: number;
  readonly readyToFinalizeQueue: true;
}

/**
 * Read-only readiness planner for locking the queue of an initialized
 * Official Retention or Custom Retention draft (`configurationLockedAt !== null`,
 * `queueFinalizedAt === null`).
 *
 * Does NOT update `queueFinalizedAt`, activate the auction, or weaken any
 * database immutability fence.
 */
export async function inspectRetentionQueueFinalizationReadiness(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<QueueFinalizationReadinessReport> {
  return Object.freeze({
    ...await inspectRetentionQueueReadiness(tx, auctionId, 'FINALIZE'),
    readyToFinalizeQueue: true as const,
  });
}

export async function inspectRetentionQueueActivationReadiness(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<
  Omit<QueueFinalizationReadinessReport, 'readyToFinalizeQueue'> &
  { readonly readyToActivate: true }
> {
  return Object.freeze({
    ...await inspectRetentionQueueReadiness(tx, auctionId, 'ACTIVATE'),
    readyToActivate: true as const,
  });
}

async function inspectRetentionQueueReadiness(
  tx: Prisma.TransactionClient,
  auctionId: string,
  operation: 'FINALIZE' | 'ACTIVATE',
): Promise<Omit<QueueFinalizationReadinessReport, 'readyToFinalizeQueue'>> {
  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      format: true,
      mode: true,
      status: true,
      phase: true,
      queueMode: true,
      configurationLockedAt: true,
      queueFinalizedAt: true,
    },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    (auction.format !== 'OFFICIAL_RETENTION' &&
      auction.format !== 'CUSTOM_RETENTION') ||
    (auction.mode !== 'EXISTING_LEAGUE' && auction.mode !== 'CUSTOM') ||
    (auction.format === 'OFFICIAL_RETENTION' &&
      auction.mode !== 'EXISTING_LEAGUE') ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.configurationLockedAt === null ||
    (
      operation === 'FINALIZE'
        ? auction.queueFinalizedAt !== null
        : auction.queueFinalizedAt === null ||
          auction.queueFinalizedAt.getTime() <
            auction.configurationLockedAt.getTime()
    ) ||
    (auction.queueMode !== 'ALL_PLAYERS' && auction.queueMode !== 'SET_WISE')
  ) {
    reject(operation === 'FINALIZE'
      ? 'draft is not initialized and awaiting queue finalization'
      : 'draft is not initialized with a finalized queue');
  }

  const [teams, players, outstandingRtm] = await Promise.all([
    tx.auctionTeam.findMany({
      where: { auctionId },
      select: {
        id: true,
        retentionInitializedAt: true,
        ownerUserId: true,
      },
    }),
    tx.auctionPlayer.findMany({
      where: { auctionId },
      orderBy: { queueOrder: 'asc' },
      select: {
        id: true,
        queueOrder: true,
        status: true,
        setNumber: true,
        setCode: true,
        teamId: true,
        soldPrice: true,
      },
    }),
    tx.auctionCustomRetentionRtmDecision.count({
      where: {
        auctionId,
        ...(operation === 'FINALIZE' ? { settledAt: null } : {}),
      },
    }),
  ]);

  if (outstandingRtm !== 0) {
    reject('unexpected outstanding RTM decision before queue finalization');
  }

  if (teams.length < 2) {
    reject('at least two participating teams required');
  }

  for (const team of teams) {
    if (team.retentionInitializedAt === null) {
      reject('participating team retention is not initialized');
    }
    if (auction.format === 'CUSTOM_RETENTION' && !team.ownerUserId) {
      reject('Custom Retention participating team missing accepted owner');
    }
  }

  if (players.length === 0) {
    reject('empty auction player queue');
  }

  const sets = new Set<number>();
  let previousSet = 0;

  for (let index = 0; index < players.length; index++) {
    const player = players[index]!;
    if (
      player.queueOrder !== index + 1 ||
      player.status !== 'QUEUED' ||
      player.teamId !== null ||
      player.soldPrice !== null
    ) {
      reject('queue ordering or player status invalid');
    }

    if (auction.queueMode === 'SET_WISE') {
      if (
        player.setNumber === null ||
        !Number.isSafeInteger(player.setNumber) ||
        player.setNumber < 1 ||
        player.setNumber < previousSet ||
        !player.setCode ||
        player.setCode.trim() !== player.setCode
      ) {
        reject('invalid SET_WISE metadata');
      }
      previousSet = player.setNumber;
      sets.add(player.setNumber);
    }
  }

  return Object.freeze({
    auctionId,
    format: auction.format,
    mode: auction.mode,
    queueMode: auction.queueMode,
    participatingTeamCount: teams.length,
    queuedPlayerCount: players.length,
    setCount: auction.queueMode === 'SET_WISE' ? sets.size : 0,
  });
}

import type { Prisma } from '../../generated/prisma/client.js';

import {
  advanceRtmDecision,
  startRtmDecision,
  type RtmDecisionCommand,
  type RtmDecisionOutcome,
  type RtmDecisionPhase,
  type RtmDecisionStart,
  type RtmDecisionState,
} from './custom-retention-rtm-decision.js';

type Row = Prisma.AuctionCustomRetentionRtmDecisionGetPayload<{}>;

type WithoutClock<T> = T extends unknown
  ? Omit<T, 'nowMs'>
  : never;

export type RtmStoreCommand = WithoutClock<RtmDecisionCommand>;

function reject(reason: string): never {
  throw new Error(`RTM storage rejected: ${reason}`);
}

function safeNumber(value: bigint): number {
  const n = Number(value);

  if (!Number.isSafeInteger(n) || n < 0) {
    reject('invalid persisted clock');
  }

  return n;
}

function validateDigest(digest: string): void {
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    reject('invalid verified origin digest');
  }
}

async function lockParent(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length !== 1 || rows[0]?.id !== auctionId) {
    reject('auction lock unavailable');
  }
}

export async function serverClock(
  tx: Prisma.TransactionClient,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ nowMs: bigint }>>`
    SELECT floor(
      extract(epoch FROM clock_timestamp()) * 1000
    )::bigint AS "nowMs"
  `;

  if (rows.length !== 1) {
    reject('database clock unavailable');
  }

  return safeNumber(rows[0].nowMs);
}

/**
 * Authoritative PostgreSQL UTC timestamp for settlement writes
 * (`AuctionPlayer.completedAt` and `settledAt`).
 */
export async function readDatabaseUtcTimestamp(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const nowMs = await serverClock(tx);
  const timestamp = new Date(nowMs);

  if (!Number.isFinite(timestamp.getTime())) {
    reject('invalid database settlement timestamp');
  }

  return timestamp;
}

export function decodeStoredRtmDecision(
  row: Row,
): RtmDecisionState {
  validateDigest(row.originDigest);

  const phases: readonly string[] = [
    'FORMER_TEAM_EXERCISE',
    'HIGHEST_BIDDER_FINAL_PRICE',
    'FORMER_TEAM_MATCH',
    'RESOLVED',
  ];

  const outcomes: readonly string[] = [
    'FORMER_TEAM_MATCHED',
    'FORMER_TEAM_DECLINED',
    'FORMER_TEAM_EXPIRED',
  ];

  if (
    !phases.includes(row.phase) ||
    (row.outcome !== null && !outcomes.includes(row.outcome))
  ) {
    reject('invalid persisted decision discriminators');
  }

  return Object.freeze({
    auctionId: row.auctionId,
    auctionPlayerId: row.auctionPlayerId,
    formerTeamId: row.formerTeamId,
    highestBidderTeamId: row.highestBidderTeamId,
    initialPrice: row.initialPrice.toFixed(2),
    currentPrice: row.currentPrice.toFixed(2),
    phase: row.phase as RtmDecisionPhase,
    revision: row.revision,
    openedAtMs: safeNumber(row.openedAtMs),
    deadlineAtMs: row.deadlineAtMs === null
      ? null
      : safeNumber(row.deadlineAtMs),
    outcome: row.outcome as RtmDecisionOutcome | null,
    winningTeamId: row.winningTeamId,
  });
}

/**
 * Internal, parent-locked state creation.
 *
 * The eventual shared engine must supply a real authorization,
 * provenance, entitlement and affordability verifier.
 * No controller or scheduler may call this directly.
 */
export async function openStoredRtmDecision(
  tx: Prisma.TransactionClient,
  input: Omit<RtmDecisionStart, 'nowMs'> & {
    readonly acceptedBidId: string;
    readonly originDigest: string;
  },
  verifyOpen: (
    tx: Prisma.TransactionClient,
    verifiedInput: Readonly<typeof input>,
  ) => Promise<void>,
): Promise<RtmDecisionState> {
  validateDigest(input.originDigest);
  await lockParent(tx, input.auctionId);

  await verifyOpen(tx, Object.freeze({ ...input }));

  const state = startRtmDecision({
    ...input,
    nowMs: await serverClock(tx),
  });

  const result = await tx.auctionCustomRetentionRtmDecision.createMany({
    data: {
      auctionId: state.auctionId,
      auctionPlayerId: state.auctionPlayerId,
      formerTeamId: state.formerTeamId,
      highestBidderTeamId: state.highestBidderTeamId,
      acceptedBidId: input.acceptedBidId,
      originDigest: input.originDigest,
      initialPrice: state.initialPrice,
      currentPrice: state.currentPrice,
      phase: state.phase,
      revision: state.revision,
      createdAtMs: BigInt(state.openedAtMs),
      openedAtMs: BigInt(state.openedAtMs),
      deadlineAtMs: state.deadlineAtMs === null
        ? null
        : BigInt(state.deadlineAtMs),
      outcome: null,
      winningTeamId: null,
      settledAt: null,
    },
  });

  if (result.count !== 1) {
    reject('decision creation failed');
  }

  return state;
}

/**
 * The verifier must authenticate the actor, validate the authoritative
 * origin and recheck the appropriate purchase/entitlement constraints.
 * Both verification and the revision update retain the parent lock.
 *
 * Resolving a decision does not perform financial settlement.
 */
export async function advanceStoredRtmDecision(
  tx: Prisma.TransactionClient,
  binding: Readonly<{
    auctionId: string;
    auctionPlayerId: string;
    acceptedBidId: string;
    originDigest: string;
  }>,
  command: RtmStoreCommand,
  authorizeAndValidate: (
    tx: Prisma.TransactionClient,
    state: RtmDecisionState,
    command: Readonly<RtmStoreCommand>,
  ) => Promise<void>,
): Promise<RtmDecisionState> {
  validateDigest(binding.originDigest);
  await lockParent(tx, binding.auctionId);

  const row = await tx.auctionCustomRetentionRtmDecision.findUnique({
    where: {
      auctionId_auctionPlayerId: {
        auctionId: binding.auctionId,
        auctionPlayerId: binding.auctionPlayerId,
      },
    },
  });

  if (
    !row ||
    row.auctionId !== binding.auctionId ||
    row.auctionPlayerId !== binding.auctionPlayerId ||
    row.acceptedBidId !== binding.acceptedBidId ||
    row.originDigest !== binding.originDigest ||
    row.settledAt !== null ||
    row.revision !== command.expectedRevision ||
    row.phase === 'RESOLVED'
  ) {
    reject('stale or unavailable decision binding');
  }

  const state = decodeStoredRtmDecision(row);

  const frozenCommand = Object.freeze({ ...command });

  await authorizeAndValidate(tx, state, frozenCommand);

  // The authoritative asynchronous verifier has completed under
  // the parent lock before the decision transition is attempted.
  const next = advanceRtmDecision(
    state,
    {
      ...frozenCommand,
      nowMs: await serverClock(tx),
    } as RtmDecisionCommand,
    () => undefined,
  );

  const updated = await tx.auctionCustomRetentionRtmDecision.updateMany({
    where: {
      auctionId: binding.auctionId,
      auctionPlayerId: binding.auctionPlayerId,
      acceptedBidId: binding.acceptedBidId,
      originDigest: binding.originDigest,
      revision: state.revision,
      phase: state.phase,
      settledAt: null,
    },
    data: {
      phase: next.phase,
      revision: next.revision,
      currentPrice: next.currentPrice,
      openedAtMs: BigInt(next.openedAtMs),
      deadlineAtMs: next.deadlineAtMs === null
        ? null
        : BigInt(next.deadlineAtMs),
      outcome: next.outcome,
      winningTeamId: next.winningTeamId,
    },
  });

  if (updated.count !== 1) {
    reject('concurrent revision update rejected');
  }

  return next;
}

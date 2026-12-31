import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  loadBoundFinalReviewFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import {
  assertFinalReviewClosureWindow,
  type FinalReviewClosureTrigger,
} from './shared-auction-closure.policy.js';

function reject(reason: string): never {
  throw new ConflictException(
    `Final review player pool rejected: ${reason}.`,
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

/**
 * Independently reconstructs the expected finalized player
 * pool from permanently bound snapshots and locked config.
 *
 * Caller must authorize closure and hold the parent auction
 * lock in the same consistent transaction used for the
 * closure integrity reader and eventual closure writer.
 *
 * The original initialization planner is used only for
 * inventory and immutable player metadata.
 *
 * Randomized queue positions and processed player states
 * are deliberately not compared to draft initialization.
 *
 * No database writes, randomization or activation occur.
 */
export async function verifyOfficialFreshSquadClosurePool(
  tx: Prisma.TransactionClient,
  auctionId: string,
  trigger: FinalReviewClosureTrigger,
  now: Date,
) {
  if (!validIdentifier(auctionId)) {
    reject('invalid auction identity');
  }

  const bound =
    await loadBoundFinalReviewFreshSquadSnapshots(
      tx,
      auctionId,
    );

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.id !== auctionId ||
    auction.datasetId !== bound.dataset.id ||
    auction.rulebookId !== bound.rulebook.id
  ) {
    reject('inconsistent snapshot binding');
  }

  assertFinalReviewClosureWindow(
    auction,
    trigger,
    now,
  );

  if (
    auction.queueMode !== 'ALL_PLAYERS' &&
    auction.queueMode !== 'SET_WISE'
  ) {
    reject('unsupported queue mode');
  }

  const excluded = auction.excludedPlayerIds;

  if (
    !Array.isArray(excluded) ||
    !excluded.every(validIdentifier) ||
    new Set(excluded).size !== excluded.length
  ) {
    reject('invalid locked player exclusions');
  }

  const expected =
    buildFreshSquadInitializationPlan({
      datasetId: bound.dataset.id,
      datasetPlayers: bound.players,
      excludedPlayerIds: excluded,
      queueMode: auction.queueMode,
    });

  if (
    expected.datasetId !== bound.dataset.id ||
    expected.queueMode !== auction.queueMode ||
    expected.playerCount === 0 ||
    expected.playerCount !==
      expected.players.length
  ) {
    reject('invalid reconstructed inventory');
  }

  const expectedByPlayer = new Map(
    expected.players.map(row => [
      row.playerId,
      row,
    ]),
  );

  if (
    expectedByPlayer.size !== expected.playerCount ||
    excluded.some(id => expectedByPlayer.has(id))
  ) {
    reject('invalid reconstructed player identities');
  }

  const actual = await tx.auctionPlayer.findMany({
    where: { auctionId },
  });

  const allocations =
    await tx.auctionPlayerAllocation.findMany({
      where: { auctionId },
    });

  if (
    actual.length !== expected.playerCount ||
    allocations.length !== expected.playerCount
  ) {
    reject('incomplete expected player inventory');
  }

  const allocated = new Set<string>();

  for (const allocation of allocations) {
    if (
      allocation.auctionId !== auctionId ||
      allocation.allocationType !== 'AUCTION_POOL' ||
      !expectedByPlayer.has(allocation.playerId) ||
      allocated.has(allocation.playerId)
    ) {
      reject('unexpected or duplicate player allocation');
    }

    allocated.add(allocation.playerId);
  }

  const playerIds = new Set<string>();
  const rowIds = new Set<string>();
  const positions = new Set<number>();

  for (const row of actual) {
    const baseline =
      expectedByPlayer.get(row.playerId);

    if (
      row.auctionId !== auctionId ||
      !validIdentifier(row.id) ||
      rowIds.has(row.id) ||
      playerIds.has(row.playerId) ||
      !baseline ||
      !allocated.has(row.playerId) ||
      !Number.isSafeInteger(row.queueOrder) ||
      row.queueOrder < 1 ||
      row.queueOrder > expected.playerCount ||
      positions.has(row.queueOrder)
    ) {
      reject('unexpected or duplicate finalized player');
    }

    if (
      exactSnapshotDecimal(row.basePrice) !==
        baseline.basePrice ||
      row.officialSerial !==
        baseline.officialSerial ||
      row.setNumber !== baseline.setNumber ||
      row.setCode !== baseline.setCode ||
      row.setAssignmentSource !==
        baseline.setAssignmentSource
    ) {
      reject('protected player metadata differs');
    }

    rowIds.add(row.id);
    playerIds.add(row.playerId);
    positions.add(row.queueOrder);
  }

  if (
    playerIds.size !== expected.playerCount ||
    allocated.size !== expected.playerCount ||
    positions.size !== expected.playerCount
  ) {
    reject('incomplete reconstructed player pool');
  }

  return Object.freeze({
    auctionId,
    datasetId: bound.dataset.id,
    rulebookId: bound.rulebook.id,
    queueMode: auction.queueMode,
    playerCount: expected.playerCount,
    expectedPlayerIds: Object.freeze(
      [...expectedByPlayer.keys()].sort(),
    ),
  });
}

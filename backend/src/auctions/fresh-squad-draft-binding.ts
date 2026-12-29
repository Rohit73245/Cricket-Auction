import type { Prisma } from '../../generated/prisma/client.js';

import {
  createPrismaSnapshotSelection,
  resolveFreshSquadSnapshotPair,
} from './fresh-squad-snapshot-resolver.js';

export interface FreshSquadDraftBindingInput {
  readonly name: string;
  readonly leagueId: string;
  readonly season: string;
}

function validateDraftInput(
  input: FreshSquadDraftBindingInput,
): FreshSquadDraftBindingInput {
  if (
    typeof input !== 'object' ||
    input === null ||
    Array.isArray(input)
  ) {
    throw new Error('Invalid Fresh Squad draft input');
  }

  const keys = Object.keys(input).sort();

  if (keys.join(',') !== 'leagueId,name,season') {
    throw new Error('Unexpected Fresh Squad draft input fields');
  }

  if (typeof input.name !== 'string') {
    throw new Error('Invalid Fresh Squad draft name');
  }

  const name = input.name.trim();

  if (!/^[\s\S]{3,40}$/.test(name)) {
    throw new Error('Invalid Fresh Squad draft name');
  }

  if (
    typeof input.leagueId !== 'string' ||
    typeof input.season !== 'string' ||
    input.leagueId.length === 0 ||
    input.season.length === 0 ||
    input.leagueId !== input.leagueId.trim() ||
    input.season !== input.season.trim()
  ) {
    throw new Error('Invalid Fresh Squad draft scope');
  }

  return Object.freeze({
    name,
    leagueId: input.leagueId,
    season: input.season,
  });
}

/**
 * Internal draft-binding operation.
 *
 * The caller owns the database transaction and must allow failures
 * to propagate so that the transaction rolls back.
 *
 * Snapshot resolution and draft insertion use the same transaction.
 * This function must not be exposed through a public endpoint until
 * application authorization and initialization are implemented.
 */
export async function bindFreshSquadDraft(
  tx: Prisma.TransactionClient,
  input: FreshSquadDraftBindingInput,
) {
  const validated = validateDraftInput(input);

  const scope = Object.freeze({
    leagueId: validated.leagueId,
    season: validated.season,
  });

  const selection = await createPrismaSnapshotSelection(tx);

  const pair = await resolveFreshSquadSnapshotPair(
    selection,
    scope,
  );

  if (
    pair.format !== 'FRESH_SQUAD' ||
    pair.leagueId !== scope.leagueId ||
    pair.season !== scope.season
  ) {
    throw new Error('Fresh Squad snapshot binding scope mismatch');
  }

  const auction = await tx.auction.create({
    data: {
      name: validated.name,
      mode: 'EXISTING_LEAGUE',
      format: 'FRESH_SQUAD',
      status: 'DRAFT',
      phase: 'IDLE',
      visibility: 'PRIVATE',
      leagueId: scope.leagueId,
      season: scope.season,
      rulebookId: pair.rulebookId,
      datasetId: pair.datasetId,
    },
    select: {
      id: true,
      name: true,
      mode: true,
      format: true,
      status: true,
      phase: true,
      visibility: true,
      leagueId: true,
      season: true,
      rulebookId: true,
      datasetId: true,
      leagueRulesId: true,
    },
  });

  if (
    typeof auction.id !== 'string' ||
    auction.id.length === 0 ||
    auction.name !== validated.name ||
    auction.mode !== 'EXISTING_LEAGUE' ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.visibility !== 'PRIVATE' ||
    auction.leagueId !== scope.leagueId ||
    auction.season !== scope.season ||
    auction.rulebookId !== pair.rulebookId ||
    auction.datasetId !== pair.datasetId ||
    auction.leagueRulesId !== null
  ) {
    throw new Error('Persisted Fresh Squad draft binding mismatch');
  }

  return Object.freeze({
    auction: Object.freeze(auction),
    snapshots: pair,
  });
}

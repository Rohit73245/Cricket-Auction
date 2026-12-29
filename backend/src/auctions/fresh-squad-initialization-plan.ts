import {
  prepareFreshSquadQueueInput,
  type FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import {
  buildFreshSquadAllPlayersPersistencePlan,
  type FreshSquadAllPlayersPersistenceRow,
} from './fresh-squad-all-players-persistence.policy.js';

import {
  planFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

import {
  buildFreshSquadQueuePersistencePlan,
  type FreshSquadQueuePersistenceRow,
} from './fresh-squad-queue-persistence.policy.js';

export type FreshSquadInitializationPlayerRow =
  | FreshSquadAllPlayersPersistenceRow
  | FreshSquadQueuePersistenceRow;

export interface FreshSquadInitializationPlan {
  readonly datasetId: string;
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly playerCount: number;
  readonly players:
    readonly FreshSquadInitializationPlayerRow[];
}

/**
 * Internal deterministic draft player initialization plan.
 *
 * The caller must:
 * - authorize the operation;
 * - acquire the parent auction lock;
 * - load and revalidate permanently bound snapshots;
 * - initialize teams and persist records atomically.
 *
 * This function does not write to the database,
 * authenticate evidence or activate an auction.
 */
export function buildFreshSquadInitializationPlan(
  input: FreshSquadQueueInput,
): FreshSquadInitializationPlan {
  const prepared = prepareFreshSquadQueueInput(input);

  const players =
    input.queueMode === 'ALL_PLAYERS'
      ? buildFreshSquadAllPlayersPersistencePlan(prepared)
      : buildFreshSquadQueuePersistencePlan(
          prepared,
          planFreshSquadSetQueue(prepared),
        );

  if (
    players.length === 0 ||
    players.length !== prepared.length
  ) {
    throw new Error('Incomplete initialization plan');
  }

  const expected = new Map(
    prepared.map(player => [player.playerId, player]),
  );

  const seen = new Set<string>();

  for (let index = 0; index < players.length; index++) {
    const row = players[index];
    const source = expected.get(row.playerId);

    if (
      !source ||
      seen.has(row.playerId) ||
      row.queueOrder !== index + 1 ||
      row.basePrice !== source.basePrice ||
      row.officialSerial !== source.officialSerial ||
      row.status !== 'QUEUED' ||
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      throw new Error('Invalid initialization player row');
    }

    seen.add(row.playerId);
  }

  if (seen.size !== expected.size) {
    throw new Error('Incomplete initialization inventory');
  }

  return Object.freeze({
    datasetId: input.datasetId,
    queueMode: input.queueMode,
    playerCount: players.length,
    players,
  });
}

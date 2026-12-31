import { randomInt } from 'node:crypto';

import {
  prepareFreshSquadQueueInput,
  type FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import {
  buildFreshSquadInitializationPlan,
  type FreshSquadInitializationPlan,
  type FreshSquadInitializationPlayerRow,
} from './fresh-squad-initialization-plan.js';

import {
  finalizeFreshSquadQueue,
} from './fresh-squad-queue.policy.js';

import {
  finalizeFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

import {
  buildFreshSquadQueuePersistencePlan,
} from './fresh-squad-queue-persistence.policy.js';

export interface FreshSquadFinalizationPlan
  extends FreshSquadInitializationPlan {
  readonly firstSetNumber: number | null;
}

function assertUnchangedInventory(
  expected: readonly FreshSquadInitializationPlayerRow[],
  actual: readonly FreshSquadInitializationPlayerRow[],
): void {
  if (
    expected.length === 0 ||
    expected.length !== actual.length
  ) {
    throw new Error('Incomplete finalization inventory.');
  }

  const byId = new Map(
    expected.map(row => [row.playerId, row]),
  );

  const seen = new Set<string>();

  for (let index = 0; index < actual.length; index++) {
    const row = actual[index];
    const original = byId.get(row.playerId);

    if (
      !original ||
      seen.has(row.playerId) ||
      row.queueOrder !== index + 1 ||
      row.basePrice !== original.basePrice ||
      row.officialSerial !== original.officialSerial ||
      row.setNumber !== original.setNumber ||
      row.setCode !== original.setCode ||
      row.setAssignmentSource !== original.setAssignmentSource ||
      row.status !== 'QUEUED' ||
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      throw new Error(
        'Finalization changed protected player metadata.',
      );
    }

    seen.add(row.playerId);
  }

  if (seen.size !== byId.size) {
    throw new Error('Incomplete finalized player inventory.');
  }
}

/**
 * Internal randomized queue planner.
 *
 * Only verified bound snapshot input is accepted by callers.
 * Authorization, persisted inventory verification, transaction
 * locking and permanent finalization are caller responsibilities.
 *
 * This function performs no database writes or activation.
 */
export function buildFreshSquadFinalizationPlan(
  input: FreshSquadQueueInput,
  randomIndex: (max: number) => number = randomInt,
): FreshSquadFinalizationPlan {
  const baseline =
    buildFreshSquadInitializationPlan(input);

  const prepared =
    prepareFreshSquadQueueInput(input);

  let players:
    readonly FreshSquadInitializationPlayerRow[];

  if (input.queueMode === 'ALL_PLAYERS') {
    const ordered =
      finalizeFreshSquadQueue(prepared, randomIndex);

    const byId = new Map(
      baseline.players.map(row => [row.playerId, row]),
    );

    players = Object.freeze(
      ordered.map((player, index) => {
        const original = byId.get(player.playerId);

        if (!original) {
          throw new Error('Unknown finalized player.');
        }

        return Object.freeze({
          ...original,
          queueOrder: index + 1,
        });
      }),
    );
  } else if (input.queueMode === 'SET_WISE') {
    players = buildFreshSquadQueuePersistencePlan(
      prepared,
      finalizeFreshSquadSetQueue(
        prepared,
        randomIndex,
      ),
    );
  } else {
    throw new Error('Unsupported queue mode.');
  }

  assertUnchangedInventory(
    baseline.players,
    players,
  );

  return Object.freeze({
    datasetId: baseline.datasetId,
    queueMode: baseline.queueMode,
    playerCount: players.length,
    players,
    firstSetNumber:
      input.queueMode === 'SET_WISE'
        ? players[0].setNumber
        : null,
  });
}

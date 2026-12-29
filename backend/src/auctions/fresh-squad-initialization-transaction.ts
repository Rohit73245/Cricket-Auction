import {
  buildFreshSquadInitializationPlan,
  type FreshSquadInitializationPlayerRow,
} from './fresh-squad-initialization-plan.js';

import type {
  FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import {
  buildFreshSquadTeamPlan,
} from './fresh-squad-team-initialization.js';

export type FreshSquadTeamPlanInput =
  Parameters<typeof buildFreshSquadTeamPlan>[0];

export type FreshSquadTeamPlan =
  ReturnType<typeof buildFreshSquadTeamPlan>;

export interface LockedInitializationInput {
  readonly auctionId: string;
  readonly status: 'IDLE';
  readonly format: 'FRESH_SQUAD';
  readonly mode: 'EXISTING_LEAGUE';
  readonly existingTeamCount: number;
  readonly existingPlayerCount: number;
  readonly existingBidCount: number;
  readonly teamInput: FreshSquadTeamPlanInput;
  readonly playerInput: FreshSquadQueueInput;
}

/**
 * Internal transaction port.
 *
 * The concrete implementation must:
 * - use one real database transaction;
 * - lock the parent auction;
 * - enforce auction-specific authorization;
 * - load and revalidate permanently bound snapshots;
 * - derive all planning inputs from trusted records;
 * - roll back all writes on any failure.
 *
 * This interface is not itself a database transaction
 * or an authorization mechanism.
 */
export interface FreshSquadInitializationTransaction {
  lockAuthorizeAndLoad(
    auctionId: string,
    actorId: string,
  ): Promise<LockedInitializationInput>;

  persistTeams(
    auctionId: string,
    plan: FreshSquadTeamPlan,
  ): Promise<number>;

  persistPlayers(
    auctionId: string,
    players: readonly FreshSquadInitializationPlayerRow[],
  ): Promise<number>;
}

export interface FreshSquadInitializationStore {
  transaction<T>(
    operation: (
      tx: FreshSquadInitializationTransaction,
    ) => Promise<T>,
  ): Promise<T>;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function initializeFreshSquadDraft(
  store: FreshSquadInitializationStore,
  auctionId: string,
  actorId: string,
): Promise<Readonly<{
  auctionId: string;
  teamCount: number;
  playerCount: number;
}>> {
  if (
    typeof auctionId !== 'string' ||
    !UUID.test(auctionId) ||
    typeof actorId !== 'string' ||
    !UUID.test(actorId)
  ) {
    throw new Error('Invalid initialization identity');
  }

  return store.transaction(async tx => {
    const input = await tx.lockAuthorizeAndLoad(
      auctionId,
      actorId,
    );

    if (
      input.auctionId !== auctionId ||
      input.status !== 'IDLE' ||
      input.format !== 'FRESH_SQUAD' ||
      input.mode !== 'EXISTING_LEAGUE'
    ) {
      throw new Error('Invalid initialization auction');
    }

    if (
      input.existingTeamCount !== 0 ||
      input.existingPlayerCount !== 0 ||
      input.existingBidCount !== 0
    ) {
      throw new Error('Auction already initialized or not empty');
    }

    if (
      input.teamInput.datasetId !==
      input.playerInput.datasetId
    ) {
      throw new Error('Initialization dataset mismatch');
    }

    // Complete both plans before any database write.
    const teams = buildFreshSquadTeamPlan(
      input.teamInput,
    );

    const players = buildFreshSquadInitializationPlan(
      input.playerInput,
    );

    const teamCount = await tx.persistTeams(
      auctionId,
      teams,
    );

    if (
      !Number.isSafeInteger(teamCount) ||
      teamCount !== input.teamInput.selectedTeamCodes.length
    ) {
      throw new Error('Incomplete team persistence');
    }

    const playerCount = await tx.persistPlayers(
      auctionId,
      players.players,
    );

    if (playerCount !== players.playerCount) {
      throw new Error('Incomplete player persistence');
    }

    return Object.freeze({
      auctionId,
      teamCount,
      playerCount,
    });
  });
}

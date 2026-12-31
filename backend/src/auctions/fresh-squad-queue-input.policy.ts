import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import {
  buildFreshSquadPlayerPool,
  type FreshSquadPoolDatasetPlayer,
  type FreshSquadPoolEntry,
} from './fresh-squad-player-pool.policy.js';

import {
  type FreshSquadSetCandidate,
} from './fresh-squad-set.policy.js';

import {
  parseReviewedBowlingEvidence,
} from './fresh-squad-bowling-evidence.policy.js';

export interface BoundQueueDatasetPlayer
  extends FreshSquadPoolDatasetPlayer {
  readonly role: FreshSquadSetCandidate['role'];
  readonly sourceEvidence: unknown;
}

export interface FreshSquadQueueInput {
  readonly datasetId: string;
  readonly datasetPlayers:
    readonly BoundQueueDatasetPlayer[];
  readonly excludedPlayerIds: readonly string[];
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
}

export type FreshSquadPreparedQueuePlayer =
  Readonly<
    FreshSquadPoolEntry &
    FreshSquadSetCandidate & {
      readonly sourceEvidence?: unknown;
    }
  >;

/**
 * Pure adapter for server-loaded, verified snapshot rows.
 *
 * The caller must authenticate the snapshot, authorize the
 * host and enforce transaction boundaries.
 *
 * This adapter does not authenticate external source files.
 */
export function prepareFreshSquadQueueInput(
  input: FreshSquadQueueInput,
): readonly FreshSquadPreparedQueuePlayer[] {
  if (
    input.queueMode !== 'ALL_PLAYERS' &&
    input.queueMode !== 'SET_WISE'
  ) {
    throw new Error('Invalid Fresh Squad queue mode.');
  }

  const pool = buildFreshSquadPlayerPool(input);

  const sourceById = new Map(
    input.datasetPlayers.map(
      player => [player.playerId, player],
    ),
  );

  const result = pool.map(player => {
    const source = sourceById.get(player.playerId);

    if (
      !source ||
      source.datasetId !== input.datasetId
    ) {
      throw new Error('Missing bound player identity.');
    }

    if (
      source.role !== 'BATTER' &&
      source.role !== 'ALL_ROUNDER' &&
      source.role !== 'WICKET_KEEPER' &&
      source.role !== 'BOWLER'
    ) {
      throw new Error('Invalid bound player role.');
    }

    const requiresBowlingEvidence =
      input.queueMode === 'SET_WISE' &&
      player.officialRetainedTeamCode !== null &&
      source.role === 'BOWLER';

    const verifiedBowlingCategory =
      requiresBowlingEvidence
        ? parseReviewedBowlingEvidence(
            player.playerId,
            source.sourceEvidence,
          ).category
        : null;

    const reviewedCorrection =
      input.queueMode === 'SET_WISE'
        ? parseReviewedOfficialSetCorrection(source)
        : null;

    return Object.freeze({
      ...player,
      role: source.role,
      verifiedBowlingCategory,
      ...(reviewedCorrection === null ? {} : {
        sourceEvidence: Object.freeze({
          officialSetCorrection: reviewedCorrection,
        }),
      }),
    });
  });

  return Object.freeze(result);
}

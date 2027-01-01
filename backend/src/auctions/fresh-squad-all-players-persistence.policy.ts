import { isScopedCustomGeneratedRelease } from './custom-retention-generated-release.policy.js';

import {
  planFreshSquadQueue,
  type FreshSquadQueueCandidate,
} from './fresh-squad-queue.policy.js';

export interface FreshSquadAllPlayersCandidate
  extends FreshSquadQueueCandidate {
  readonly basePrice: string;
}

export interface FreshSquadAllPlayersPersistenceRow {
  readonly playerId: string;
  readonly queueOrder: number;
  readonly basePrice: string;
  readonly officialSerial: number | null;
  readonly setNumber: null;
  readonly setCode: null;
  readonly setAssignmentSource: null;
  readonly status: 'QUEUED';
  readonly teamId: null;
  readonly soldPrice: null;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DECIMAL =
  /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

/**
 * Deterministic draft persistence plan.
 *
 * Inputs must originate from a revalidated bound snapshot.
 * Randomization is deliberately deferred until auction start.
 *
 * No database writes, authorization or activation occur here.
 */
export function buildFreshSquadAllPlayersPersistencePlan(
  players: readonly FreshSquadAllPlayersCandidate[],
  customReleaseIds?: ReadonlySet<string>,
): readonly FreshSquadAllPlayersPersistenceRow[] {
  if (
    !Array.isArray(players) ||
    players.length === 0 ||
    players.length > 2147483647
  ) {
    throw new Error('Invalid All Players inventory');
  }

  const serials = new Set<number>();

  for (const player of players) {
    if (
      !player ||
      typeof player.playerId !== 'string' ||
      !UUID.test(player.playerId)
    ) {
      throw new Error('Invalid persistence player identity');
    }

    if (
      typeof player.basePrice !== 'string' ||
      !DECIMAL.test(player.basePrice) ||
      player.basePrice === '0.00'
    ) {
      throw new Error('Invalid verified base price');
    }

    if (
      player.role !== 'BATTER' &&
      player.role !== 'ALL_ROUNDER' &&
      player.role !== 'WICKET_KEEPER' &&
      player.role !== 'BOWLER'
    ) {
      throw new Error('Invalid verified player role');
    }

    if (player.officialSerial !== null) {
      if (
        !Number.isSafeInteger(player.officialSerial) ||
        player.officialSerial <= 0 ||
        player.officialSerial > 2147483647 ||
        serials.has(player.officialSerial)
      ) {
        throw new Error('Invalid or duplicate official serial');
      }

      serials.add(player.officialSerial);
    }
  }

  const additional = players.filter(
    player => isScopedCustomGeneratedRelease(player, customReleaseIds),
  );

  const standard = players.filter(
    player => !customReleaseIds?.has(player.playerId),
  );

  const originalOrder = additional.length === 0
    ? planFreshSquadQueue(players)
    : standard.length > 0
      ? planFreshSquadQueue(standard)
      : [];

  const ordered = additional.length === 0
    ? originalOrder
    : [
        ...originalOrder.filter(p => p.officialRetainedTeamCode !== null),
        ...additional.slice().sort(
          (a, b) => a.playerId.localeCompare(b.playerId),
        ),
        ...originalOrder.filter(p => p.officialRetainedTeamCode === null),
      ];

  if (new Set(ordered.map(player => player.playerId)).size !== players.length) {
    throw new Error('Incomplete or duplicate All Players queue.');
  }

  return Object.freeze(
    ordered.map((player, index) => Object.freeze({
      playerId: player.playerId,
      queueOrder: index + 1,
      basePrice: player.basePrice,
      officialSerial: player.officialSerial,
      setNumber: null,
      setCode: null,
      setAssignmentSource: null,
      status: 'QUEUED' as const,
      teamId: null,
      soldPrice: null,
    })),
  );
}

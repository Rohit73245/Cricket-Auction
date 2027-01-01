import { isScopedCustomGeneratedRelease } from './custom-retention-generated-release.policy.js';

import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import type {
  FreshSquadSetQueueEntry,
} from './fresh-squad-set-queue.policy.js';

export interface FreshSquadPersistencePlayer {
  readonly playerId: string;
  readonly basePrice: string;
  readonly officialRetainedTeamCode: string | null;
  readonly officialSerial: number | null;
  readonly officialSetNumber: number | null;
  readonly officialSetCode: string | null;
}

export interface FreshSquadQueuePersistenceRow {
  readonly playerId: string;
  readonly queueOrder: number;
  readonly basePrice: string;
  readonly officialSerial: number | null;
  readonly setNumber: number;
  readonly setCode: string;
  readonly setAssignmentSource:
    | 'OFFICIAL'
    | 'MOCK_RETAINED'
    | 'MOCK_ADJUSTMENT';
  readonly status: 'QUEUED';
  readonly teamId: null;
  readonly soldPrice: null;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DECIMAL =
  /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function positiveInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}

function canonicalText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim()
  );
}

/**
 * Internal persistence planner.
 *
 * Inputs must originate from the same permanently bound,
 * revalidated dataset and its server-generated queue.
 *
 * This function does not authorize requests, authenticate
 * snapshot evidence, write records or activate auctions.
 */
export function buildFreshSquadQueuePersistencePlan(
  players: readonly FreshSquadPersistencePlayer[],
  queue: readonly FreshSquadSetQueueEntry[],
  customReleaseIds?: ReadonlySet<string>,
): readonly FreshSquadQueuePersistenceRow[] {
  if (
    !Array.isArray(players) ||
    !Array.isArray(queue) ||
    players.length === 0 ||
    players.length !== queue.length
  ) {
    throw new Error('Invalid persistence inventory');
  }

  const byId = new Map<string, FreshSquadPersistencePlayer>();

  for (const player of players) {
    if (
      !player ||
      typeof player.playerId !== 'string' ||
      !UUID.test(player.playerId) ||
      byId.has(player.playerId)
    ) {
      throw new Error('Invalid or duplicate persistence player');
    }

    if (
      typeof player.basePrice !== 'string' ||
      !DECIMAL.test(player.basePrice) ||
      player.basePrice === '0.00'
    ) {
      throw new Error('Invalid verified base price');
    }

    byId.set(player.playerId, player);
  }

  const seen = new Set<string>();
  const serials = new Set<number>();
  const setCodes = new Map<string, number>();
  const setNumbers = new Map<number, string>();

  let previousSet = 0;
  let previousOfficialSerial = 0;
  let previousOfficialSourceSet = 0;
  let previousOfficialOperationalSet = 0;
  let officialStarted = false;

  const rows: FreshSquadQueuePersistenceRow[] = [];

  for (const entry of queue) {
    if (!entry) {
      throw new Error('Invalid queue entry');
    }

    const player = byId.get(entry.playerId);

    if (!player || seen.has(entry.playerId)) {
      throw new Error('Unknown or duplicate queue player');
    }

    if (
      !positiveInteger(entry.queueOrder) ||
      entry.queueOrder !== rows.length + 1
    ) {
      throw new Error('Invalid queue position');
    }

    if (
      !positiveInteger(entry.operationalSetNumber) ||
      entry.operationalSetNumber < previousSet ||
      entry.operationalSetNumber > previousSet + 1 ||
      !canonicalText(entry.setCode)
    ) {
      throw new Error('Invalid operational set');
    }

    if (
      setCodes.has(entry.setCode) &&
      setCodes.get(entry.setCode) !== entry.operationalSetNumber
    ) {
      throw new Error('Conflicting set code');
    }

    if (
      setNumbers.has(entry.operationalSetNumber) &&
      setNumbers.get(entry.operationalSetNumber) !== entry.setCode
    ) {
      throw new Error('Conflicting set number');
    }

    if (
      entry.officialSerial !== player.officialSerial ||
      entry.officialSetNumber !== player.officialSetNumber ||
      entry.officialSetCode !== player.officialSetCode
    ) {
      throw new Error('Queue differs from bound official metadata');
    }

    let source:
      FreshSquadQueuePersistenceRow['setAssignmentSource'];

    if (entry.assignmentSource === 'GENERATED') {
      const customReleased = isScopedCustomGeneratedRelease(
        player, customReleaseIds,
      );
      if (
        officialStarted ||
        (!customReleased && !canonicalText(player.officialRetainedTeamCode)) ||
        player.officialSerial !== null ||
        player.officialSetNumber !== null ||
        player.officialSetCode !== null ||
        !entry.setCode.startsWith('FS-')
      ) {
        throw new Error('Invalid generated retained assignment');
      }

      source = customReleased ? 'MOCK_ADJUSTMENT' : 'MOCK_RETAINED';
    } else if (entry.assignmentSource === 'OFFICIAL') {
      const reviewedCorrection =
        parseReviewedOfficialSetCorrection(player);

      const sourceSetNumber =
        reviewedCorrection?.correctedSetNumber ??
        player.officialSetNumber;

      if (
        !positiveInteger(sourceSetNumber) ||
        player.officialRetainedTeamCode !== null ||
        !positiveInteger(player.officialSerial) ||
        !positiveInteger(player.officialSetNumber) ||
        !canonicalText(player.officialSetCode) ||
        entry.setCode !== player.officialSetCode ||
        serials.has(player.officialSerial) ||
        sourceSetNumber < previousOfficialSourceSet ||
        (
          sourceSetNumber === previousOfficialSourceSet &&
          (
            player.officialSerial <= previousOfficialSerial ||
            entry.operationalSetNumber !== previousOfficialOperationalSet
          )
        ) ||
        (
          sourceSetNumber > previousOfficialSourceSet &&
          officialStarted &&
          entry.operationalSetNumber <= previousOfficialOperationalSet
        )
      ) {
        throw new Error('Invalid official assignment');
      }

      officialStarted = true;
      previousOfficialSerial = player.officialSerial;
      previousOfficialSourceSet = sourceSetNumber;
      previousOfficialOperationalSet = entry.operationalSetNumber;
      serials.add(player.officialSerial);

      source =
        reviewedCorrection === null &&
        entry.operationalSetNumber === player.officialSetNumber
          ? 'OFFICIAL'
          : 'MOCK_ADJUSTMENT';
    } else {
      throw new Error('Unsupported assignment source');
    }

    seen.add(entry.playerId);
    setCodes.set(entry.setCode, entry.operationalSetNumber);
    setNumbers.set(entry.operationalSetNumber, entry.setCode);
    previousSet = entry.operationalSetNumber;

    rows.push(Object.freeze({
      playerId: player.playerId,
      queueOrder: entry.queueOrder,
      basePrice: player.basePrice,
      officialSerial: player.officialSerial,
      setNumber: entry.operationalSetNumber,
      setCode: entry.setCode,
      setAssignmentSource: source,
      status: 'QUEUED',
      teamId: null,
      soldPrice: null,
    }));
  }

  if (seen.size !== players.length) {
    throw new Error('Incomplete persistence inventory');
  }

  return Object.freeze(rows);
}

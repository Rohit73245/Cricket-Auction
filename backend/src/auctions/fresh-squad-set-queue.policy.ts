import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import { randomInt } from 'node:crypto';

import {
  planFreshSquadSets,
  type FreshSquadSetCandidate,
} from './fresh-squad-set.policy.js';

export interface FreshSquadSetQueueEntry {
  readonly playerId: string;
  readonly queueOrder: number;
  readonly operationalSetNumber: number;
  readonly setCode: string;
  readonly assignmentSource: 'GENERATED' | 'OFFICIAL';
  readonly officialSerial: number | null;
  readonly officialSetNumber: number | null;
  readonly officialSetCode: string | null;
}

function shuffle<T>(
  input: readonly T[],
  randomIndex: (max: number) => number,
): T[] {
  const result = [...input];

  for (let i = result.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);

    if (
      !Number.isSafeInteger(j) ||
      j < 0 ||
      j > i
    ) {
      throw new Error('Invalid random queue index.');
    }

    [result[i], result[j]] =
      [result[j], result[i]];
  }

  return result;
}

/**
 * Pure Set-wise queue planner.
 *
 * Inputs must originate from the verified bound snapshot.
 * Generated set membership is preserved during finalization.
 *
 * Operational numbering is separate from original official
 * set metadata. Persistence mapping is a caller responsibility.
 *
 * This function does not enforce auction-start authorization,
 * transaction locking or one-time execution.
 */
export function planFreshSquadSetQueue(
  players: readonly FreshSquadSetCandidate[],
  randomIndex?: (max: number) => number,
  customReleaseIds?: ReadonlySet<string>,
): readonly FreshSquadSetQueueEntry[] {
  const plan = planFreshSquadSets(players, customReleaseIds);

  const entries: FreshSquadSetQueueEntry[] = [];
  const assigned = new Set<string>();

  const byId = new Map(
    players.map(player => [player.playerId, player]),
  );

  const officialCodes = new Map<string, number>();
  const officialNumbers = new Map<number, string>();

  const generatedCodes = new Set(
    plan.generatedSets.map(set => set.code),
  );

  let operationalSetNumber = 0;

  function append(
    playerId: string,
    setCode: string,
    assignmentSource: 'GENERATED' | 'OFFICIAL',
  ): void {
    const player = byId.get(playerId);

    if (!player || assigned.has(playerId)) {
      throw new Error('Invalid or duplicate queue assignment.');
    }

    assigned.add(playerId);

    entries.push(Object.freeze({
      playerId,
      queueOrder: entries.length + 1,
      operationalSetNumber,
      setCode,
      assignmentSource,
      officialSerial: player.officialSerial,
      officialSetNumber: player.officialSetNumber,
      officialSetCode: player.officialSetCode,
    }));
  }

  for (const set of plan.generatedSets) {
    operationalSetNumber++;

    const playerIds = randomIndex
      ? shuffle(set.playerIds, randomIndex)
      : [...set.playerIds];

    for (const playerId of playerIds) {
      append(playerId, set.code, 'GENERATED');
    }
  }

  let previousOfficialSet: number | null = null;

  // Preserve official serial order within each source set.
  const orderedOfficialPlayers = plan.officialPlayers
    .map(player => ({
      player,
      number:
        parseReviewedOfficialSetCorrection(player)?.correctedSetNumber ??
        player.officialSetNumber!,
    }))
    .sort((a, b) =>
      a.number - b.number ||
      a.player.officialSerial! - b.player.officialSerial!,
    );

  for (const { player, number } of orderedOfficialPlayers) {
    const code = player.officialSetCode!;

    if (generatedCodes.has(code)) {
      throw new Error('Generated and official set code collision.');
    }

    if (
      officialCodes.has(code) &&
      officialCodes.get(code) !== number
    ) {
      throw new Error('Conflicting official set code.');
    }

    if (
      officialNumbers.has(number) &&
      officialNumbers.get(number) !== code
    ) {
      throw new Error('Conflicting official set number.');
    }

    officialCodes.set(code, number);
    officialNumbers.set(number, code);

    if (
      previousOfficialSet !== null &&
      number < previousOfficialSet
    ) {
      throw new Error('Invalid official set transition.');
    }

    if (number !== previousOfficialSet) {
      operationalSetNumber++;
      previousOfficialSet = number;
    }

    append(player.playerId, code, 'OFFICIAL');
  }

  if (assigned.size !== players.length) {
    throw new Error('Incomplete queue assignment.');
  }

  return Object.freeze(entries);
}

export function finalizeFreshSquadSetQueue(
  players: readonly FreshSquadSetCandidate[],
  randomIndex: (max: number) => number = randomInt,
): readonly FreshSquadSetQueueEntry[] {
  return planFreshSquadSetQueue(players, randomIndex);
}

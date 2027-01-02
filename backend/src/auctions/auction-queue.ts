import { randomInt } from 'node:crypto';

export interface QueueCandidate {
  playerId: string;
  setNumber?: number | null;
  officialSerial?: number | null;
  setAssignmentSource?: string | null;
  player?: { name: string };
}

function isRetained(player: QueueCandidate): boolean {
  return player.setAssignmentSource === 'MOCK_RETAINED';
}

function isRandomizedGroup(player: QueueCandidate): boolean {
  return (
    isRetained(player) ||
    player.setAssignmentSource === 'CUSTOM_HOST'
  );
}

export function orderAuctionQueue<T extends QueueCandidate>(
  players: readonly T[],
): T[] {
  return [...players].sort((a, b) => {
    const aSet = a.setNumber ?? Infinity;
    const bSet = b.setNumber ?? Infinity;

    if (aSet !== bSet) return aSet - bSet;
    if (aSet === Infinity) return 0;

    if (isRetained(a) !== isRetained(b)) {
      return isRetained(a) ? -1 : 1;
    }

    const aSerial = a.officialSerial ?? Infinity;
    const bSerial = b.officialSerial ?? Infinity;

    if (aSerial !== bSerial) return aSerial - bSerial;

    return (
      (a.player?.name ?? '').localeCompare(
        b.player?.name ?? '', 'en',
        { sensitivity: 'base' },
      ) || a.playerId.localeCompare(b.playerId)
    );
  });
}

export function finalizeAuctionQueue<T extends QueueCandidate>(
  players: readonly T[],
  randomIndex: (max: number) => number = randomInt,
): T[] {
  const ordered = orderAuctionQueue(players);

  let start = 0;

  while (start < ordered.length) {
    const first = ordered[start];

    if (first.setNumber == null || !isRandomizedGroup(first)) {
      start++;
      continue;
    }

    let end = start + 1;

    while (
      end < ordered.length &&
      ordered[end].setNumber === first.setNumber &&
      ordered[end].setAssignmentSource === first.setAssignmentSource
    ) {
      end++;
    }

    for (let i = end - 1; i > start; i--) {
      const j = start + randomIndex(i - start + 1);
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }

    start = end;
  }

  return ordered;
}


export interface CustomQueueInventoryPlayer {
  readonly playerId: string;
  readonly queueOrder: number;
}

export interface CustomQueuePlayer {
  readonly playerId: string;
  readonly queueOrder: number;
  readonly setNumber: number | null;
  readonly setCode: string | null;
  readonly setAssignmentSource: 'CUSTOM_HOST' | null;
}

function invalidCustomQueue(reason: string): never {
  throw new Error(`Invalid custom auction queue: ${reason}`);
}

/**
 * Builds one authoritative queue for both fully customised formats.
 *
 * Input inventory contains only auction-pool players.
 * Retained players and players from another auction are not eligible.
 * Set-wise grouping is host-defined; within-set ordering is randomized
 * using the existing shared queue engine.
 */
export function buildCustomAuctionQueuePlan(
  queueMode: 'ALL_PLAYERS' | 'SET_WISE',
  inventory: readonly CustomQueueInventoryPlayer[],
  groups?: unknown,
  randomIndex: (max: number) => number = randomInt,
): readonly CustomQueuePlayer[] {
  if (
    queueMode !== 'ALL_PLAYERS' &&
    queueMode !== 'SET_WISE'
  ) {
    invalidCustomQueue('unsupported queue mode');
  }

  if (inventory.length === 0) {
    invalidCustomQueue('empty player inventory');
  }

  const ordered = [...inventory].sort(
    (a, b) => a.queueOrder - b.queueOrder,
  );

  const available = new Set<string>();

  for (let index = 0; index < ordered.length; index++) {
    const player = ordered[index]!;

    if (
      typeof player.playerId !== 'string' ||
      !player.playerId ||
      player.queueOrder !== index + 1 ||
      available.has(player.playerId)
    ) {
      invalidCustomQueue('invalid provisional inventory');
    }

    available.add(player.playerId);
  }

  if (queueMode === 'ALL_PLAYERS') {
    if (
      groups !== undefined &&
      (!Array.isArray(groups) || groups.length !== 0)
    ) {
      invalidCustomQueue('All Players cannot contain sets');
    }

    return Object.freeze(
      ordered.map(player => Object.freeze({
        playerId: player.playerId,
        queueOrder: player.queueOrder,
        setNumber: null,
        setCode: null,
        setAssignmentSource: null,
      })),
    );
  }

  if (!Array.isArray(groups) || groups.length === 0) {
    invalidCustomQueue('at least one set is required');
  }

  const assigned = new Set<string>();
  const names = new Set<string>();

  const candidates: Array<{
    playerId: string;
    setNumber: number;
    setCode: string;
    setAssignmentSource: 'CUSTOM_HOST';
  }> = [];

  for (let index = 0; index < groups.length; index++) {
    const raw: unknown = groups[index];

    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw)
    ) {
      invalidCustomQueue('invalid set definition');
    }

    const group = raw as Record<string, unknown>;

    if (
      typeof group.setName !== 'string' ||
      !Array.isArray(group.playerIds) ||
      group.playerIds.length === 0
    ) {
      invalidCustomQueue('invalid or empty set');
    }

    const name = group.setName.trim().normalize('NFC');

    const nameKey = name.toLowerCase();

    if (!name || names.has(nameKey)) {
      invalidCustomQueue('empty or duplicate set name');
    }

    names.add(nameKey);

    for (const playerId of group.playerIds) {
      if (
        typeof playerId !== 'string' ||
        !available.has(playerId) ||
        assigned.has(playerId)
      ) {
        invalidCustomQueue(
          'unknown or duplicate assigned player',
        );
      }

      assigned.add(playerId);

      candidates.push({
        playerId,
        setNumber: index + 1,
        setCode: name,
        setAssignmentSource: 'CUSTOM_HOST',
      });
    }
  }

  if (assigned.size !== available.size) {
    invalidCustomQueue('unassigned auction-pool players');
  }

  const finalized = finalizeAuctionQueue(
    candidates,
    randomIndex,
  );

  return Object.freeze(
    finalized.map((player, index) =>
      Object.freeze({
        ...player,
        queueOrder: index + 1,
      }),
    ),
  );
}

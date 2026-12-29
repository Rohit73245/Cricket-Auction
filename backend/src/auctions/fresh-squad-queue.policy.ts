import { randomInt } from 'node:crypto';

const ROLE_ORDER = [
  'BATTER',
  'ALL_ROUNDER',
  'WICKET_KEEPER',
  'BOWLER',
] as const;

type QueueRole = typeof ROLE_ORDER[number];

export interface FreshSquadQueueCandidate {
  playerId: string;
  role: QueueRole;
  classification: 'CAPPED' | 'UNCAPPED' | 'ASSOCIATE' | null;
  officialRetainedTeamCode: string | null;
  officialSerial: number | null;
}

function retainedGroup(
  player: FreshSquadQueueCandidate,
): number {
  const role = ROLE_ORDER.indexOf(player.role);

  if (role < 0) {
    throw new Error('Unsupported retained player role.');
  }

  if (player.classification === 'CAPPED') {
    return role;
  }

  if (player.classification === 'UNCAPPED') {
    return ROLE_ORDER.length + role;
  }

  throw new Error(
    'Unsupported retained player classification.',
  );
}

export function planFreshSquadQueue<
  T extends FreshSquadQueueCandidate,
>(
  players: readonly T[],
): T[] {
  const ids = new Set<string>();
  const serials = new Set<number>();

  const retained: T[] = [];
  const official: T[] = [];

  for (const player of players) {
    if (
      typeof player.playerId !== 'string' ||
      !player.playerId.trim() ||
      ids.has(player.playerId)
    ) {
      throw new Error('Invalid or duplicate player ID.');
    }

    ids.add(player.playerId);

    if (player.officialRetainedTeamCode !== null) {
      if (
        typeof player.officialRetainedTeamCode !== 'string' ||
        !player.officialRetainedTeamCode.trim()
      ) {
        throw new Error('Invalid retained team code.');
      }

      retainedGroup(player);
      retained.push(player);
      continue;
    }

    const serial = player.officialSerial;

    if (
      serial === null ||
      !Number.isSafeInteger(serial) ||
      serial <= 0 ||
      serials.has(serial)
    ) {
      throw new Error('Invalid or duplicate official serial.');
    }

    serials.add(serial);
    official.push(player);
  }

  retained.sort((a, b) =>
    retainedGroup(a) - retainedGroup(b) ||
    a.playerId.localeCompare(b.playerId),
  );

  official.sort((a, b) =>
    a.officialSerial! - b.officialSerial!,
  );

  return [...retained, ...official];
}

export function finalizeFreshSquadQueue<
  T extends FreshSquadQueueCandidate,
>(
  players: readonly T[],
  randomIndex: (max: number) => number = randomInt,
): T[] {
  const ordered = planFreshSquadQueue(players);

  let start = 0;

  while (
    start < ordered.length &&
    ordered[start].officialRetainedTeamCode !== null
  ) {
    const group = retainedGroup(ordered[start]);

    let end = start + 1;

    while (
      end < ordered.length &&
      ordered[end].officialRetainedTeamCode !== null &&
      retainedGroup(ordered[end]) === group
    ) {
      end++;
    }

    for (let i = end - 1; i > start; i--) {
      const max = i - start + 1;
      const index = randomIndex(max);

      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= max
      ) {
        throw new Error('Invalid random queue index.');
      }

      const j = start + index;
      [ordered[i], ordered[j]] =
        [ordered[j], ordered[i]];
    }

    start = end;
  }

  return ordered;
}

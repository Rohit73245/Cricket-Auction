import { isScopedCustomGeneratedRelease } from './custom-retention-generated-release.policy.js';

export const GENERATED_SET_CAPACITY = 10;

const CATEGORIES = [
  'BATTER',
  'ALL_ROUNDER',
  'WICKET_KEEPER',
  'FAST_BOWLER',
  'SPIN_BOWLER',
] as const;

export type GeneratedSetCategory =
  typeof CATEGORIES[number];

export interface FreshSquadSetCandidate {
  playerId: string;
  role:
    | 'BATTER'
    | 'ALL_ROUNDER'
    | 'WICKET_KEEPER'
    | 'BOWLER';
  classification:
    | 'CAPPED'
    | 'UNCAPPED'
    | 'ASSOCIATE'
    | null;
  officialRetainedTeamCode: string | null;
  officialSerial: number | null;
  officialSetNumber: number | null;
  officialSetCode: string | null;

  // Must originate from validated bound snapshot evidence.
  // This pure policy does not authenticate that evidence.
  verifiedBowlingCategory?: 'PACE' | 'SPIN' | null;
}

export interface GeneratedFreshSquadSet {
  code: string;
  category: GeneratedSetCategory;
  classification: 'CAPPED' | 'UNCAPPED';
  sequence: number;
  playerIds: string[];
}

function resolveCategory(
  player: FreshSquadSetCandidate,
): GeneratedSetCategory {
  switch (player.role) {
    case 'BATTER':
    case 'ALL_ROUNDER':
    case 'WICKET_KEEPER':
      return player.role;

    case 'BOWLER':
      if (player.verifiedBowlingCategory === 'PACE') {
        return 'FAST_BOWLER';
      }

      if (player.verifiedBowlingCategory === 'SPIN') {
        return 'SPIN_BOWLER';
      }

      throw new Error(
        'Verified bowling category is required.',
      );

    default:
      throw new Error('Unsupported generated set role.');
  }
}

export function planFreshSquadSets<
  T extends FreshSquadSetCandidate,
>(
  players: readonly T[],
  customReleaseIds?: ReadonlySet<string>,
): {
  generatedSets: GeneratedFreshSquadSet[];
  officialPlayers: T[];
} {
  const ids = new Set<string>();
  const serials = new Set<number>();
  const officialPlayers: T[] = [];

  const groups = new Map<string, string[]>();

  for (const player of players) {
    if (
      typeof player.playerId !== 'string' ||
      !player.playerId.trim() ||
      ids.has(player.playerId)
    ) {
      throw new Error('Invalid or duplicate player ID.');
    }

    ids.add(player.playerId);

    const customReleased = isScopedCustomGeneratedRelease(
      player, customReleaseIds,
    );

    if (player.officialRetainedTeamCode === null && !customReleased) {
      const serial = player.officialSerial;
      const setNumber = player.officialSetNumber;

      if (
        serial === null ||
        !Number.isSafeInteger(serial) ||
        serial <= 0 ||
        serials.has(serial)
      ) {
        throw new Error(
          'Invalid or duplicate official serial.',
        );
      }

      if (
        setNumber === null ||
        !Number.isSafeInteger(setNumber) ||
        setNumber <= 0 ||
        typeof player.officialSetCode !== 'string' ||
        !player.officialSetCode.trim()
      ) {
        throw new Error('Invalid official set metadata.');
      }

      serials.add(serial);
      officialPlayers.push(player);
      continue;
    }

    if (
      !customReleased &&
      (
        typeof player.officialRetainedTeamCode !== 'string' ||
        !player.officialRetainedTeamCode.trim()
      )
    ) {
      throw new Error('Invalid retained team code.');
    }

    if (
      player.classification !== 'CAPPED' &&
      player.classification !== 'UNCAPPED'
    ) {
      throw new Error(
        'Unsupported retained classification.',
      );
    }

    const category = resolveCategory(player);
    const key = `${player.classification}:${category}`;

    const group = groups.get(key) ?? [];

    group.push(player.playerId);
    groups.set(key, group);
  }

  const generatedSets: GeneratedFreshSquadSet[] = [];

  for (const classification of [
    'CAPPED',
    'UNCAPPED',
  ] as const) {
    for (const category of CATEGORIES) {
      const group = [
        ...(groups.get(
          `${classification}:${category}`,
        ) ?? []),
      ].sort();

      for (
        let offset = 0;
        offset < group.length;
        offset += GENERATED_SET_CAPACITY
      ) {
        const sequence =
          Math.floor(offset / GENERATED_SET_CAPACITY) + 1;

        generatedSets.push({
          code:
            `FS-${classification}-${category}-${sequence}`,
          category,
          classification,
          sequence,
          playerIds: group.slice(
            offset,
            offset + GENERATED_SET_CAPACITY,
          ),
        });
      }
    }
  }

  officialPlayers.sort(
    (a, b) => a.officialSerial! - b.officialSerial!,
  );

  return {
    generatedSets,
    officialPlayers,
  };
}

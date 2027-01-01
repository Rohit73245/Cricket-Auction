export type RetentionClassification =
  'CAPPED' | 'INDIAN_UNCAPPED';

export interface PreviousRetentionPlayer {
  readonly playerKey: string;
  readonly previousTeamCode: string;
  readonly classification?: RetentionClassification | null;
}

export interface RetentionSelection {
  readonly playerKey: string;
  readonly teamCode: string;
}

export type RetentionSlotRules =
  | {
      readonly mode: 'EXISTING_LEAGUE';
      readonly maximumSquadSize: number;
    }
  | {
      readonly mode: 'CUSTOM';
      readonly maximumSquadSize: number;
      readonly maximumRetentionSlots: number;
      readonly rtmEnabled: boolean;
    };

export interface RetentionSlotInput {
  readonly rules: RetentionSlotRules;
  readonly teamCodes: readonly string[];
  readonly previousPlayers: readonly PreviousRetentionPlayer[];
  readonly retentions: readonly RetentionSelection[];
}

function fail(reason: string): never {
  throw new Error(`Invalid retention slots: ${reason}`);
}

function key(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.trim() !== value
  ) {
    fail('identity');
  }

  return value;
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0;
}

/**
 * Pure pre-finalization slot accounting.
 *
 * Previous-player identity and classification must come from
 * the verified inventory, never from a retention request.
 *
 * Does not assign released players, deduct money, consume RTMs,
 * perform activation or decide the disposition of players from
 * nonparticipating teams.
 */
export function calculateCustomRetentionSlots(
  input: RetentionSlotInput,
) {
  const { rules } = input;

  if (
    !rules ||
    !nonnegativeInteger(rules.maximumSquadSize) ||
    rules.maximumSquadSize === 0
  ) {
    fail('maximum squad size');
  }

  if (
    rules.mode !== 'EXISTING_LEAGUE' &&
    rules.mode !== 'CUSTOM'
  ) {
    fail('mode');
  }

  const existing = rules.mode === 'EXISTING_LEAGUE';

  const maximumSlots = existing
    ? 6
    : rules.maximumRetentionSlots;

  const rtmEnabled = existing
    ? true
    : rules.rtmEnabled;

  if (
    !nonnegativeInteger(maximumSlots) ||
    maximumSlots > rules.maximumSquadSize ||
    typeof rtmEnabled !== 'boolean'
  ) {
    fail('configured retention rules');
  }

  if (
    !Array.isArray(input.teamCodes) ||
    input.teamCodes.length < 2 ||
    !Array.isArray(input.previousPlayers) ||
    !Array.isArray(input.retentions)
  ) {
    fail('configuration');
  }

  const teams = new Map<string, {
    keys: string[];
    capped: number;
    indianUncapped: number;
  }>();

  for (const code of input.teamCodes) {
    const identity = key(code);

    if (teams.has(identity)) fail('duplicate team');

    teams.set(identity, {
      keys: [],
      capped: 0,
      indianUncapped: 0,
    });
  }

  const inventory = new Map<
    string, PreviousRetentionPlayer
  >();

  for (const player of input.previousPlayers) {
    const identity = key(player.playerKey);

    key(player.previousTeamCode);

    if (inventory.has(identity)) {
      fail('duplicate inventory player');
    }

    inventory.set(identity, player);
  }

  const selected = new Set<string>();

  for (const selection of input.retentions) {
    const playerKey = key(selection.playerKey);
    const teamCode = key(selection.teamCode);

    const player = inventory.get(playerKey);
    const team = teams.get(teamCode);

    if (!team || !player) {
      fail('unknown team or player');
    }

    if (player.previousTeamCode !== teamCode) {
      fail('previous team mismatch');
    }

    if (selected.has(playerKey)) {
      fail('duplicate retained player');
    }

    selected.add(playerKey);
    team.keys.push(playerKey);

    if (team.keys.length > maximumSlots) {
      fail('retention slot limit');
    }

    if (existing) {
      if (player.classification === 'CAPPED') {
        team.capped++;
      } else if (
        player.classification === 'INDIAN_UNCAPPED'
      ) {
        team.indianUncapped++;
      } else {
        fail('unverified official classification');
      }

      if (team.capped > 5) {
        fail('capped player limit');
      }

      if (team.indianUncapped > 2) {
        fail('uncapped Indian player limit');
      }
    }
  }

  return Object.freeze({
    mode: rules.mode,
    maximumSlots,
    rtmEnabled,
    teams: Object.freeze(
      Array.from(teams, ([teamCode, state]) => {
        const retainedCount = state.keys.length;
        const remaining = maximumSlots - retainedCount;

        return Object.freeze({
          teamCode,
          retainedPlayerKeys: Object.freeze([...state.keys]),
          retainedCount,
          remainingRetentionSlots: remaining,
          rtmEntitlementIfFinalized: rtmEnabled
            ? remaining
            : 0,
          remainingCappedSlots: existing
            ? Math.min(remaining, 5 - state.capped)
            : null,
          remainingIndianUncappedSlots: existing
            ? Math.min(remaining, 2 - state.indianUncapped)
            : null,
        });
      }),
    ),
  });
}

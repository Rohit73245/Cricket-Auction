import { createHash } from 'node:crypto';

import {
  importPreviousSquadEntries,
  type PreviousSquadDraftPlayer,
} from './custom-retention-previous-squad-import.js';

import { exactAuctionMoney } from './shared-auction-rules.js';

export interface FullyCustomisedRetentionDraftInput {
  readonly auctionId: unknown;
  readonly teams: unknown;
  readonly teamPurse: unknown;
  readonly currency: unknown;
  readonly previousPlayers: unknown;
}

type Currency = 'INR' | 'USD' | 'VIRTUAL_POINTS';

interface DraftTeam {
  readonly teamCode: string;
  readonly teamName: string;
  readonly logoUrl: string | null;
}

export interface CustomRetentionDraftPlayer
  extends Omit<PreviousSquadDraftPlayer, 'playerId'> {
  readonly sourcePlayerId: string | null;
  readonly previousTeamCode: string;
  readonly draftPlayerKey: string;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid custom draft ${field}`);
  }

  const result = value.trim().normalize('NFC');

  if (
    !result ||
    result.length > 2048 ||
    result.includes('\0')
  ) {
    throw new Error(`Invalid custom draft ${field}`);
  }

  return result;
}

function identity(value: string): string {
  return value
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function currency(value: unknown): Currency {
  let normalized = requiredText(value, 'currency')
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  if (normalized === 'POINTS') normalized = 'VIRTUAL_POINTS';

  if (
    normalized !== 'INR' &&
    normalized !== 'USD' &&
    normalized !== 'VIRTUAL_POINTS'
  ) {
    throw new Error('Unsupported custom auction currency');
  }

  return normalized;
}

function logo(value: unknown): string | null {
  if (
    value === null ||
    value === undefined ||
    value === ''
  ) return null;

  const raw = requiredText(value, 'team logo URL');

  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid custom team logo URL');
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid custom team logo URL');
  }

  return raw;
}

function normalizeTeams(input: unknown) {
  if (!Array.isArray(input) || input.length < 2) {
    throw new Error('At least two custom teams are required');
  }

  const codes = new Set<string>();
  const names = new Set<string>();
  const aliases = new Map<string, DraftTeam>();

  const teams: DraftTeam[] = [];

  for (const item of input) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      throw new Error('Invalid custom team');
    }

    const record = item as Record<string, unknown>;

    for (const key of Object.keys(record)) {
      if (!['teamCode', 'teamName', 'logoUrl'].includes(key)) {
        throw new Error(`Unexpected custom team field: ${key}`);
      }
    }

    const teamCode = requiredText(record.teamCode, 'team code');
    const teamName = requiredText(record.teamName, 'team name');

    const codeKey = identity(teamCode);
    const nameKey = identity(teamName);

    if (codes.has(codeKey)) {
      throw new Error('Duplicate custom team code');
    }

    if (names.has(nameKey)) {
      throw new Error('Duplicate custom team name');
    }

    const team = Object.freeze({
      teamCode,
      teamName,
      logoUrl: logo(record.logoUrl),
    });

    for (const alias of new Set([codeKey, nameKey])) {
      if (aliases.has(alias)) {
        throw new Error('Ambiguous custom team identity');
      }

      aliases.set(alias, team);
    }

    codes.add(codeKey);
    names.add(nameKey);
    teams.push(team);
  }

  return { teams, aliases };
}

export function prepareFullyCustomisedTeamConfiguration(
  input: Pick<
    FullyCustomisedRetentionDraftInput,
    'teams' | 'currency' | 'teamPurse'
  >,
) {
  const auctionCurrency = currency(input.currency);

  if (
    typeof input.teamPurse !== 'string' ||
    exactAuctionMoney(input.teamPurse) <= 0n
  ) {
    throw new Error('Invalid custom team purse');
  }

  const teamPurse = input.teamPurse;

  const { teams, aliases } = normalizeTeams(input.teams);

  return {
    currency: auctionCurrency,
    teamPurse,
    teams,
    aliases,
  };
}

export function buildCustomAuctionDraftPlayerKey(
  auctionId: string,
  playerId: string | null,
  name: string,
): string {
  const sourceIdentity = playerId === null
    ? ['name', identity(name)]
    : ['external', playerId];

  return createHash('sha256')
    .update(JSON.stringify([auctionId, sourceIdentity]))
    .digest('hex');
}

/**
 * Prepares auction-scoped draft data only.
 *
 * This does not create database records, assign global Player IDs,
 * deduct retention prices, calculate RTM entitlement or activate auctions.
 */
export function prepareFullyCustomisedRetentionDraft(
  input: FullyCustomisedRetentionDraftInput,
) {
  if (
    !input ||
    typeof input.auctionId !== 'string' ||
    !UUID.test(input.auctionId)
  ) {
    throw new Error('Invalid custom auction draft identity');
  }

  const auctionId = input.auctionId;

  const {
    currency: auctionCurrency,
    teamPurse,
    teams,
    aliases,
  } = prepareFullyCustomisedTeamConfiguration(input);

  // Revalidate normalized individual, CSV or Excel import results.
  const imported = importPreviousSquadEntries(input.previousPlayers);

  const previousPlayers: CustomRetentionDraftPlayer[] = [];
  const keys = new Set<string>();

  const squads = new Map<string, CustomRetentionDraftPlayer[]>();

  for (const team of teams) {
    squads.set(team.teamCode, []);
  }

  for (const player of imported) {
    const team = aliases.get(identity(player.previousTeam));

    if (!team) {
      throw new Error(
        `Unknown previous team for player: ${player.name}`,
      );
    }

    // Scoped to this auction, never a global Player identifier.
    // A missing optional upload ID is resolved by unambiguous
    // normalized name within this validated draft only.
    const draftPlayerKey = buildCustomAuctionDraftPlayerKey(
      auctionId, player.playerId, player.name,
    );

    if (keys.has(draftPlayerKey)) {
      throw new Error('Duplicate custom draft player identity');
    }

    keys.add(draftPlayerKey);

    const { playerId, ...details } = player;

    const entry = Object.freeze({
      ...details,
      sourcePlayerId: playerId,
      previousTeamCode: team.teamCode,
      draftPlayerKey,
    });

    previousPlayers.push(entry);
    squads.get(team.teamCode)!.push(entry);
  }

  const preparedTeams = teams.map(team => Object.freeze({
    ...team,
    teamPurse,
    previousPlayers: Object.freeze([...squads.get(team.teamCode)!]),
  }));

  return Object.freeze({
    auctionId,
    mode: 'CUSTOM' as const,
    format: 'CUSTOM_RETENTION' as const,
    currency: auctionCurrency,
    teamPurse,
    teams: Object.freeze(preparedTeams),
    previousPlayers: Object.freeze(previousPlayers),
  });
}

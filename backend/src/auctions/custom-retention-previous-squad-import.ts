import { exactAuctionMoney } from './shared-auction-rules.js';

type Role =
  | 'BATTER'
  | 'BOWLER'
  | 'ALL_ROUNDER'
  | 'WICKET_KEEPER';

type Classification = 'CAPPED' | 'UNCAPPED' | 'ASSOCIATE';

export interface PreviousSquadDraftPlayer {
  readonly playerId: string | null;
  readonly name: string;
  readonly role: Role;
  readonly basePrice: string;
  readonly previousTeam: string;
  readonly previousPrice: string;
  readonly nationality: string | null;
  readonly photoUrl: string | null;
  readonly age: number | null;
  readonly city: string | null;
  readonly battingStyle: string | null;
  readonly bowlingStyle: string | null;
  readonly classification: Classification | null;
}

export type CustomAuctionDraftPlayer = Omit<
  PreviousSquadDraftPlayer,
  'previousTeam' | 'previousPrice'
>;

type Field = keyof PreviousSquadDraftPlayer;

type ImportRow = number | Readonly<{ number: number; fresh: true }>;

function importRow(number: number, fresh: boolean): ImportRow {
  return fresh ? { number, fresh: true } : number;
}

export const PREVIOUS_SQUAD_COLUMNS = Object.freeze([
  'Player ID',
  'Player Name',
  'Role',
  'Base Price',
  'Previous Team',
  'Previous Price',
  'Nationality',
  'Photo URL',
  'Age',
  'City',
  'Batting Style',
  'Bowling Style',
  'Classification',
]);

const MAX_ROWS = 10_000;
const MAX_CSV_BYTES = 5 * 1024 * 1024;

const REQUIRED: readonly Field[] = [
  'name',
  'role',
  'basePrice',
  'previousTeam',
  'previousPrice',
];

const HEADERS: Record<string, Field> = {
  playerid: 'playerId',
  playername: 'name',
  name: 'name',
  role: 'role',
  baseprice: 'basePrice',
  previousteam: 'previousTeam',
  previousprice: 'previousPrice',
  nationality: 'nationality',
  photourl: 'photoUrl',
  age: 'age',
  city: 'city',
  battingstyle: 'battingStyle',
  bowlingstyle: 'bowlingStyle',
  classification: 'classification',
};

const FIELDS = new Set<string>(Object.values(HEADERS));

const ROLES = new Set<string>([
  'BATTER',
  'BOWLER',
  'ALL_ROUNDER',
  'WICKET_KEEPER',
]);

const CLASSIFICATIONS = new Set<string>([
  'CAPPED',
  'UNCAPPED',
  'ASSOCIATE',
]);

function fail(row: ImportRow, field: string): never {
  const label = typeof row === 'number'
    ? 'Previous squad'
    : 'Fresh Squad player';

  const number = typeof row === 'number' ? row : row.number;

  throw new Error(`${label} row ${number}: invalid ${field}`);
}

function blank(value: unknown): boolean {
  return value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '');
}

function text(
  value: unknown,
  row: ImportRow,
  field: string,
  required = false,
): string | null {
  if (blank(value)) {
    if (required) fail(row, field);
    return null;
  }

  if (typeof value !== 'string') fail(row, field);

  const result = value.trim().normalize('NFC');

  if (result.includes('\0') || result.length > 2048) {
    fail(row, field);
  }

  return result;
}

function price(
  value: unknown,
  row: ImportRow,
  field: string,
  positive: boolean,
): string {
  if (
    typeof value !== 'string' &&
    typeof value !== 'number'
  ) fail(row, field);

  if (
    typeof value === 'number' &&
    !Number.isFinite(value)
  ) fail(row, field);

  const raw = String(value).trim();

  const match =
    /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,2}))?$/.exec(raw);

  if (!match) fail(row, field);

  const normalized =
    `${match[1]}.${(match[2] ?? '').padEnd(2, '0')}`;

  const amount = exactAuctionMoney(normalized);

  if (positive && amount <= 0n) fail(row, field);

  return normalized;
}

function role(value: unknown, row: ImportRow): Role {
  const raw = text(value, row, 'role', true)!;

  let normalized = raw
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  if (normalized === 'ALLROUNDER') normalized = 'ALL_ROUNDER';
  if (normalized === 'WICKETKEEPER') normalized = 'WICKET_KEEPER';

  if (!ROLES.has(normalized)) fail(row, 'role');

  return normalized as Role;
}

function age(value: unknown, row: ImportRow): number | null {
  if (blank(value)) return null;

  if (
    typeof value !== 'number' &&
    typeof value !== 'string'
  ) fail(row, 'age');

  if (!/^[0-9]{1,3}$/.test(String(value).trim())) {
    fail(row, 'age');
  }

  const result = Number(value);

  if (!Number.isInteger(result) || result < 1 || result > 120) {
    fail(row, 'age');
  }

  return result;
}

function photoUrl(value: unknown, row: ImportRow): string | null {
  const raw = text(value, row, 'photo URL');

  if (raw === null) return null;

  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    return fail(row, 'photo URL');
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) fail(row, 'photo URL');

  return raw;
}

function normalize(
  value: unknown,
  row: ImportRow,
): PreviousSquadDraftPlayer;
function normalize(
  value: unknown,
  row: ImportRow,
  fresh: true,
): CustomAuctionDraftPlayer;
function normalize(
  value: unknown,
  row: ImportRow,
  fresh = false,
): PreviousSquadDraftPlayer | CustomAuctionDraftPlayer {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) fail(row, 'player entry');

  const input = value as Record<string, unknown>;

  for (const key of Object.keys(input)) {
    if (
      !FIELDS.has(key) ||
      (fresh && (key === 'previousTeam' || key === 'previousPrice'))
    ) fail(row, `column ${key}`);
  }

  const classificationValue = text(
    input.classification,
    row,
    'classification',
  )?.toUpperCase() ?? null;

  if (
    classificationValue !== null &&
    !CLASSIFICATIONS.has(classificationValue)
  ) fail(row, 'classification');

  let externalId = input.playerId;

  if (
    typeof externalId === 'number' &&
    Number.isSafeInteger(externalId) &&
    externalId >= 0
  ) {
    externalId = String(externalId);
  }

  return Object.freeze({
    playerId: text(externalId, row, 'player ID'),
    name: text(input.name, row, 'player name', true)!,
    role: role(input.role, row),
    basePrice: price(input.basePrice, row, 'base price', true),
    ...(fresh ? {} : {
      previousTeam: text(input.previousTeam, row, 'previous team', true)!,
      previousPrice: price(input.previousPrice, row, 'previous price', false),
    }),
    nationality: text(input.nationality, row, 'nationality'),
    photoUrl: photoUrl(input.photoUrl, row),
    age: age(input.age, row),
    city: text(input.city, row, 'city'),
    battingStyle: text(input.battingStyle, row, 'batting style'),
    bowlingStyle: text(input.bowlingStyle, row, 'bowling style'),
    classification: classificationValue as Classification | null,
  });
}

function checkDuplicates<T extends CustomAuctionDraftPlayer>(
  entries: readonly {
    player: T;
    row: ImportRow;
  }[],
  fresh = false,
): readonly T[] {
  if (!entries.length || entries.length > MAX_ROWS) {
    throw new Error(fresh
      ? 'Invalid Fresh Squad player pool size'
      : 'Invalid previous squad size');
  }

  const ids = new Set<string>();
  const names = new Map<string, boolean>();

  for (const { player, row } of entries) {
    if (player.playerId !== null) {
      if (ids.has(player.playerId)) fail(row, 'duplicate player ID');
      ids.add(player.playerId);
    }

    const key = player.name.toLowerCase().replace(/\s+/g, ' ');
    const hasId = player.playerId !== null;
    const previous = names.get(key);

    if (previous !== undefined && (!previous || !hasId)) {
      fail(row, 'ambiguous duplicate player name');
    }

    names.set(key, hasId);
  }

  return Object.freeze(entries.map(entry => entry.player));
}

function importPlayerEntries<T extends CustomAuctionDraftPlayer>(
  input: unknown,
  fresh: boolean,
  normalizeEntry: (value: unknown, row: ImportRow) => T,
): readonly T[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > MAX_ROWS
  ) {
    throw new Error(fresh
      ? 'Invalid Fresh Squad player entries'
      : 'Invalid previous squad entries');
  }

  return checkDuplicates(input.map((value: unknown, index: number) => ({
    player: normalizeEntry(value, importRow(index + 1, fresh)),
    row: importRow(index + 1, fresh),
  })), fresh);
}

export function importPreviousSquadEntries(
  input: unknown,
): readonly PreviousSquadDraftPlayer[] {
  return importPlayerEntries(input, false, (value, row) =>
    normalize(value, row));
}

export function importFreshSquadPlayerEntries(
  input: unknown,
): readonly CustomAuctionDraftPlayer[] {
  return importPlayerEntries(input, true, (value, row) =>
    normalize(value, row, true));
}

function importPlayerSheet<T extends CustomAuctionDraftPlayer>(
  input: unknown,
  fresh: boolean,
  normalizeEntry: (value: unknown, row: ImportRow) => T,
): readonly T[] {
  if (
    !Array.isArray(input) ||
    input.length < 2 ||
    input.length > MAX_ROWS + 1 ||
    !Array.isArray(input[0])
  ) {
    throw new Error(fresh
      ? 'Invalid Fresh Squad player sheet'
      : 'Invalid previous squad sheet');
  }

  const seen = new Set<Field>();

  const fields: Field[] = input[0].map(
    (header: unknown) => {
      if (typeof header !== 'string') fail(importRow(1, fresh), 'header');

      const key = header.trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, '');

      if (!Object.hasOwn(HEADERS, key)) {
        fail(importRow(1, fresh), `unknown header ${header}`);
      }

      const field = HEADERS[key];

      if (
        fresh &&
        (field === 'previousTeam' || field === 'previousPrice')
      ) fail(importRow(1, fresh), `column ${field}`);

      if (seen.has(field)) fail(importRow(1, fresh), 'duplicate column');

      seen.add(field);
      return field;
    },
  );

  const requiredFields: readonly Field[] = fresh
    ? ['name', 'role', 'basePrice']
    : REQUIRED;

  for (const required of requiredFields) {
    if (!seen.has(required)) fail(importRow(1, fresh), `missing ${required}`);
  }

  const entries: {
    player: T;
    row: ImportRow;
  }[] = [];

  for (let index = 1; index < input.length; index++) {
    const cells: unknown = input[index];
    const row = importRow(index + 1, fresh);

    if (!Array.isArray(cells)) fail(row, 'sheet row');

    if (cells.every(blank)) continue;

    if (cells.length > fields.length) {
      fail(row, 'extra columns');
    }

    const record: Record<string, unknown> = Object.create(null);

    for (let column = 0; column < fields.length; column++) {
      record[fields[column]] = cells[column];
    }

    entries.push({
      player: normalizeEntry(record, row),
      row,
    });
  }

  return checkDuplicates(entries, fresh);
}

export function importPreviousSquadSheet(
  input: unknown,
): readonly PreviousSquadDraftPlayer[] {
  return importPlayerSheet(input, false, (value, row) =>
    normalize(value, row));
}

export function importFreshSquadPlayerSheet(
  input: unknown,
): readonly CustomAuctionDraftPlayer[] {
  return importPlayerSheet(input, true, (value, row) =>
    normalize(value, row, true));
}

function parseCustomPlayerCsv(
  input: unknown,
  fresh = false,
): string[][] {
  const label = fresh ? 'Fresh Squad player' : 'Previous squad';
  if (
    typeof input !== 'string' ||
    Buffer.byteLength(input, 'utf8') > MAX_CSV_BYTES
  ) {
    throw new Error(`Invalid ${label.toLowerCase()} CSV size`);
  }

  const source = input.replace(/^\uFEFF/, '');

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'START' | 'UNQUOTED' | 'QUOTED' | 'AFTER_QUOTE' =
    'START';

  function finishField() {
    row.push(field);
    field = '';
    state = 'START';
  }

  function finishRow() {
    finishField();
    rows.push(row);
    row = [];

    if (rows.length > MAX_ROWS + 1) {
      throw new Error(`${label} CSV row limit exceeded`);
    }
  }

  for (let index = 0; index < source.length; index++) {
    const char = source[index];

    if (state === 'QUOTED') {
      if (char === '"') state = 'AFTER_QUOTE';
      else field += char;
      continue;
    }

    if (state === 'AFTER_QUOTE' && char === '"') {
      field += '"';
      state = 'QUOTED';
      continue;
    }

    if (char === ',') {
      finishField();
      continue;
    }

    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') {
        index++;
      }

      finishRow();
      continue;
    }

    if (state === 'AFTER_QUOTE') {
      throw new Error(`Malformed ${label.toLowerCase()} CSV quote`);
    }

    if (char === '"') {
      if (state !== 'START') {
        throw new Error(`Malformed ${label.toLowerCase()} CSV quote`);
      }

      state = 'QUOTED';
      continue;
    }

    field += char;
    state = 'UNQUOTED';
  }

  if (state === 'QUOTED') {
    throw new Error(`Unclosed ${label.toLowerCase()} CSV quote`);
  }

  if (field.length || row.length || state !== 'START') {
    finishRow();
  }

  return rows;
}

export function importPreviousSquadCsv(
  input: unknown,
): readonly PreviousSquadDraftPlayer[] {
  return importPreviousSquadSheet(parseCustomPlayerCsv(input));
}

export function importFreshSquadPlayerCsv(
  input: unknown,
): readonly CustomAuctionDraftPlayer[] {
  return importFreshSquadPlayerSheet(parseCustomPlayerCsv(input, true));
}

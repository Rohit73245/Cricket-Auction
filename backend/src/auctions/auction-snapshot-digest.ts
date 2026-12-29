import { createHash, timingSafeEqual } from 'node:crypto';

type Row = Readonly<Record<string, unknown>>;

const RULEBOOK_FIELDS = [
  'id',
  'leagueId',
  'season',
  'format',
  'version',
  'currency',
  'teamPurse',
  'minimumSquadSize',
  'maximumSquadSize',
  'maximumOverseasPlayers',
  'maximumOverseasInXI',
  'minimumLocalPlayers',
  'minimumUnder22Players',
  'bidIncrements',
  'retentionPolicy',
  'rtmPolicy',
  'eligibilityPolicy',
  'sourceEvidence',
] as const;

const DATASET_FIELDS = [
  'id',
  'leagueId',
  'season',
  'version',
  'sourceEvidence',
  'freshSquadReady',
  'officialRetentionReady',
  'customRetentionReady',
  'contentRevision',
] as const;

const TEAM_FIELDS = [
  'datasetId',
  'teamCode',
  'teamName',
  'officialTotalSpent',
  'officialRemainingPurse',
  'officialRetainedCount',
  'officialOverseasCount',
  'sourceEvidence',
] as const;

const PLAYER_FIELDS = [
  'datasetId',
  'playerId',
  'playerName',
  'nationality',
  'role',
  'classification',
  'isOverseas',
  'isIndianUncapped',
  'historicalTeamCode',
  'officialRetainedTeamCode',
  'isOfficialAuctionListed',
  'isEligibleReleasedPlayer',
  'basePrice',
  'priceSource',
  'officialSerial',
  'officialSetNumber',
  'officialSetCode',
  'officialSalary',
  'officialRetentionDeduction',
  'sourceEvidence',
] as const;

export function canonicalSnapshotJson(value: unknown): string {
  const active = new WeakSet<object>();

  function encode(input: unknown, depth: number): string {
    if (depth > 100) {
      throw new TypeError('Canonical snapshot is too deeply nested.');
    }

    if (input === null) {
      return 'null';
    }

    if (typeof input === 'string' || typeof input === 'boolean') {
      return JSON.stringify(input);
    }

    if (typeof input === 'number') {
      if (!Number.isSafeInteger(input) || Object.is(input, -0)) {
        throw new TypeError('Invalid canonical numeric value.');
      }
      return JSON.stringify(input);
    }

    if (typeof input !== 'object') {
      throw new TypeError('Unsupported canonical snapshot value.');
    }

    if (active.has(input)) {
      throw new TypeError('Cyclic canonical snapshot.');
    }

    active.add(input);

    try {
      if (Array.isArray(input)) {
        if (Reflect.ownKeys(input).length !== input.length + 1) {
          throw new TypeError('Invalid canonical array structure.');
        }

        const entries: string[] = [];

        for (let index = 0; index < input.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(
            input,
            String(index),
          );

          if (!descriptor || !('value' in descriptor)) {
            throw new TypeError('Sparse or accessor array.');
          }

          entries.push(encode(descriptor.value, depth + 1));
        }

        return `[${entries.join(',')}]`;
      }

      const prototype = Object.getPrototypeOf(input);

      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('Unsupported canonical object type.');
      }

      const keys = Object.keys(input).sort();

      if (Reflect.ownKeys(input).length !== keys.length) {
        throw new TypeError('Unsupported canonical object properties.');
      }

      const entries = keys.map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          input,
          key,
        );

        if (!descriptor || !('value' in descriptor)) {
          throw new TypeError('Canonical accessors are unsupported.');
        }

        return `${JSON.stringify(key)}:${encode(
          descriptor.value,
          depth + 1,
        )}`;
      });

      return `{${entries.join(',')}}`;
    } finally {
      active.delete(input);
    }
  }

  return encode(value, 0);
}

function field(row: Row, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(row, name);

  if (!descriptor || !('value' in descriptor)) {
    throw new TypeError(`Missing snapshot field: ${name}`);
  }

  if (descriptor.value === undefined) {
    throw new TypeError(`Undefined snapshot field: ${name}`);
  }

  return descriptor.value;
}

function exactMoney(value: unknown): string | null {
  if (value === null) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new TypeError('Money must be an exact decimal string.');
  }

  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(value);

  if (!match) {
    throw new TypeError('Invalid snapshot decimal amount.');
  }

  return `${match[1]}.${(match[2] ?? '').padEnd(2, '0')}`;
}

function exactRevision(value: unknown): string {
  const text = typeof value === 'bigint'
    ? value.toString()
    : value;

  if (
    typeof text !== 'string' ||
    !/^(0|[1-9]\d*)$/.test(text) ||
    text.length > 19 ||
    BigInt(text) > 9223372036854775807n
  ) {
    throw new TypeError('Invalid snapshot content revision.');
  }

  return text;
}

function project(
  row: Row,
  fields: readonly string[],
  moneyFields: readonly string[] = [],
): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);

  for (const name of fields) {
    const value = field(row, name);

    result[name] = moneyFields.includes(name)
      ? exactMoney(value)
      : value;
  }

  return result;
}

function sortedRows(
  rows: readonly Row[],
  datasetId: unknown,
  key: string,
  fields: readonly string[],
  moneyFields: readonly string[],
): Record<string, unknown>[] {
  if (!Array.isArray(rows)) {
    throw new TypeError('Snapshot rows must be an array.');
  }

  const seen = new Set<string>();

  const entries = rows.map((row) => {
    const content = project(row, fields, moneyFields);
    const identity = content[key];

    if (
      typeof identity !== 'string' ||
      !identity ||
      identity.trim() !== identity ||
      seen.has(identity)
    ) {
      throw new TypeError(`Invalid or duplicate snapshot ${key}.`);
    }

    if (content.datasetId !== datasetId) {
      throw new TypeError('Cross-dataset snapshot row.');
    }

    seen.add(identity);

    return { identity, content };
  });

  entries.sort((a, b) =>
    a.identity < b.identity ? -1 :
    a.identity > b.identity ? 1 : 0,
  );

  return entries.map(({ content }) => content);
}

function digest(schema: string, content: unknown): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({ schema, content }), 'utf8')
    .digest('hex');
}

export function calculateRulebookDigest(rulebook: Row): string {
  const content = project(
    rulebook,
    RULEBOOK_FIELDS,
    ['teamPurse'],
  );

  if (content.teamPurse === null) {
    throw new TypeError('Rulebook team purse is required.');
  }

  return digest('cricket-auction:rulebook:v1', content);
}

export function calculateDatasetDigest(
  dataset: Row,
  teams: readonly Row[],
  players: readonly Row[],
): string {
  const content = project(dataset, DATASET_FIELDS);

  if (typeof content.id !== 'string' || !content.id) {
    throw new TypeError('Dataset identity is required.');
  }

  content.contentRevision = exactRevision(content.contentRevision);

  content.teams = sortedRows(
    teams,
    content.id,
    'teamCode',
    TEAM_FIELDS,
    ['officialTotalSpent', 'officialRemainingPurse'],
  );

  content.players = sortedRows(
    players,
    content.id,
    'playerId',
    PLAYER_FIELDS,
    ['basePrice', 'officialSalary', 'officialRetentionDeduction'],
  );

  return digest('cricket-auction:dataset:v1', content);
}

export function matchesSnapshotDigest(
  expected: unknown,
  calculated: unknown,
): boolean {
  if (
    typeof expected !== 'string' ||
    typeof calculated !== 'string' ||
    !/^[0-9a-f]{64}$/.test(expected) ||
    !/^[0-9a-f]{64}$/.test(calculated)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(calculated, 'hex'),
  );
}

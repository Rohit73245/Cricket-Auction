export interface FreshSquadConfiguration {
  readonly selectedTeamCodes: readonly string[];
  readonly excludedPlayerIds: readonly string[];
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fail(message: string): never {
  throw new Error(
    `Invalid Fresh Squad configuration: ${message}`,
  );
}

function canonicalText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function validateArray(
  value: unknown,
  field: string,
  minimum: number,
  validator: (value: unknown) => boolean,
): readonly string[] {
  if (!Array.isArray(value) || value.length < minimum) {
    fail(`Invalid ${field} array.`);
  }

  const result: string[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (typeof item !== 'string' || !validator(item)) {
      fail(`Invalid ${field} entry.`);
    }

    if (seen.has(item)) {
      fail(`Duplicate ${field} entry.`);
    }

    seen.add(item);
    result.push(item);
  }

  return Object.freeze(result);
}

/**
 * Structural validation only.
 *
 * Team membership and player eligibility must also
 * be validated against the permanently bound dataset
 * inside the authorized database transaction.
 */
export function parseFreshSquadConfiguration(
  input: unknown,
): FreshSquadConfiguration {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    fail('Expected configuration object.');
  }

  const row = input as Record<string, unknown>;

  const keys = Object.keys(row).sort();

  const expected = [
    'excludedPlayerIds',
    'queueMode',
    'selectedTeamCodes',
  ];

  if (
    keys.length !== expected.length ||
    keys.some((key, index) => key !== expected[index])
  ) {
    fail('Unexpected or missing configuration properties.');
  }

  if (
    row.queueMode !== 'ALL_PLAYERS' &&
    row.queueMode !== 'SET_WISE'
  ) {
    fail('Invalid queue mode.');
  }

  const selectedTeamCodes = validateArray(
    row.selectedTeamCodes,
    'selected teams',
    2,
    canonicalText,
  );

  const excludedPlayerIds = validateArray(
    row.excludedPlayerIds,
    'excluded players',
    0,
    value =>
      typeof value === 'string' &&
      UUID.test(value) &&
      value !== '00000000-0000-0000-0000-000000000000',
  );

  return Object.freeze({
    selectedTeamCodes,
    excludedPlayerIds,
    queueMode: row.queueMode,
  });
}

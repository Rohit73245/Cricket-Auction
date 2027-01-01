import { BadRequestException } from '@nestjs/common';
import type {
  CustomRetentionConfiguration,
} from './fully-customised-retention-persistence.js';

export interface CreateCustomRetentionDraftRequest {
  readonly name: string;
  readonly visibility: 'PRIVATE' | 'PUBLIC';
  readonly configuration: CustomRetentionConfiguration;
}

export interface SaveCustomRetentionDraftRequest {
  readonly expectedRevision: number;
  readonly configuration: CustomRetentionConfiguration;
}

function invalid(): never {
  throw new BadRequestException('Invalid retention draft request.');
}

function exactRecord(
  input: unknown,
  expectedKeys: readonly string[],
): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    invalid();
  }

  const prototype = Object.getPrototypeOf(input);

  if (
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    invalid();
  }

  const keys = Reflect.ownKeys(input);

  if (
    keys.length !== expectedKeys.length ||
    keys.some(key =>
      typeof key !== 'string' || !expectedKeys.includes(key)
    )
  ) {
    invalid();
  }

  const result = Object.create(null) as Record<string, unknown>;

  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
      invalid();
    }

    result[key] = descriptor.value;
  }

  return result;
}

/**
 * Validates transport shape only.
 *
 * Financial rules, player eligibility, previous-squad integrity
 * and team normalization remain authoritative in the existing
 * draft preparation and persistence services.
 */
function configuration(input: unknown): CustomRetentionConfiguration {
  const record = exactRecord(input, [
    'teams',
    'teamPurse',
    'currency',
    'previousPlayers',
  ]);

  if (
    !Array.isArray(record.teams) ||
    !Array.isArray(record.previousPlayers) ||
    typeof record.teamPurse !== 'string' ||
    typeof record.currency !== 'string'
  ) {
    invalid();
  }

  return Object.freeze({
    teams: record.teams,
    teamPurse: record.teamPurse,
    currency: record.currency,
    previousPlayers: record.previousPlayers,
  });
}

/**
 * Authentication must be obtained independently from the
 * existing authenticated-session infrastructure.
 *
 * The request cannot establish the actor or auction identity.
 */
export function parseCreateCustomRetentionDraftRequest(
  input: unknown,
): CreateCustomRetentionDraftRequest {
  const record = exactRecord(input, [
    'name',
    'visibility',
    'configuration',
  ]);

  if (
    typeof record.name !== 'string' ||
    (
      record.visibility !== 'PRIVATE' &&
      record.visibility !== 'PUBLIC'
    )
  ) {
    invalid();
  }

  const name = record.name.trim();

  if (name.length < 3 || name.length > 40) {
    invalid();
  }

  return Object.freeze({
    name,
    visibility: record.visibility,
    configuration: configuration(record.configuration),
  });
}

export function parseSaveCustomRetentionDraftRequest(
  input: unknown,
): SaveCustomRetentionDraftRequest {
  const record = exactRecord(input, [
    'expectedRevision',
    'configuration',
  ]);

  if (
    typeof record.expectedRevision !== 'number' ||
    !Number.isSafeInteger(record.expectedRevision) ||
    record.expectedRevision < 0 ||
    record.expectedRevision >= 2147483647
  ) {
    invalid();
  }

  return Object.freeze({
    expectedRevision: record.expectedRevision,
    configuration: configuration(record.configuration),
  });
}

import {
  normalizeEmail,
  normalizeUsername,
} from './account-validation.policy.js';

export type NormalizedLoginIdentifier = Readonly<{
  type: 'USERNAME' | 'EMAIL';
  value: string;
}>;

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

const UNPAIRED_SURROGATE_PATTERN = /[\uD800-\uDFFF]/u;

export function normalizeLoginIdentifier(
  input: unknown,
): NormalizedLoginIdentifier | null {
  if (
    typeof input !== 'string' ||
    CONTROL_CHARACTER_PATTERN.test(input) ||
    UNPAIRED_SURROGATE_PATTERN.test(input)
  ) {
    return null;
  }

  const trimmed = input.trim();

  if (trimmed.includes('@')) {
    const email = normalizeEmail(trimmed);

    return email === null
      ? null
      : Object.freeze({
          type: 'EMAIL',
          value: email,
        });
  }

  const username = normalizeUsername(trimmed);

  return username === null
    ? null
    : Object.freeze({
        type: 'USERNAME',
        value: username,
      });
}

import { describe, expect, it } from 'vitest';

import { isValidUserId } from './account-id.policy.js';

describe('Account ID policy', () => {
  const validIds = [
    '12345678-1234-4234-8234-123456789abc',
    '12345678-1234-4234-9234-123456789abc',
    '12345678-1234-4234-a234-123456789abc',
    '12345678-1234-4234-b234-123456789abc',
    'ABCDEF12-ABCD-4ABC-ABCD-ABCDEF123456',
  ];

  it.each(validIds)(
    'accepts valid UUID v4: %s',
    value => {
      expect(isValidUserId(value)).toBe(true);
    },
  );

  const invalidIds: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    {},
    [],
    '',
    'invalid',
    '00000000-0000-0000-0000-000000000000',
    '12345678-1234-1234-8234-123456789abc',
    '12345678-1234-5234-8234-123456789abc',
    '12345678-1234-7234-8234-123456789abc',
    '12345678-1234-4234-7234-123456789abc',
    '12345678-1234-4234-c234-123456789abc',
    '12345678-1234-4234-8234-123456789ab',
    '12345678-1234-4234-8234-123456789abcd',
    '12345678-1234-4234-8234-123456789abz',
    '12345678123442348234123456789abc',
    ' 12345678-1234-4234-8234-123456789abc',
    '12345678-1234-4234-8234-123456789abc ',
    '12345678-1234-4234-8234-123456789abc\n',
    '12345678-1234-4234-8234-123456789abc\0',
  ];

  it.each(invalidIds)(
    'rejects invalid account ID: %s',
    value => {
      expect(isValidUserId(value)).toBe(false);
    },
  );
});

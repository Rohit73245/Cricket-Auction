import { describe, expect, it } from 'vitest';

import { hasLogoutOutcomeRevision } from './auth-logout-outcome.policy.js';

describe('durable logout outcome revision policy', () => {
  it.each([
    [0n, 0n],
    [7n, 7n],
    [9223372036854775807n, 9223372036854775807n],
  ])('accepts unchanged pending revision', (original, current) => {
    expect(
      hasLogoutOutcomeRevision('SESSION_LOGOUT', 'PENDING', original, current),
    ).toBe(true);
  });

  it.each([
    [0n, 1n],
    [7n, 8n],
    [9223372036854775806n, 9223372036854775807n],
  ])('accepts exactly one committed revision advance', (original, current) => {
    expect(
      hasLogoutOutcomeRevision(
        'SESSION_LOGOUT',
        'LOGOUT_COMMITTED',
        original,
        current,
      ),
    ).toBe(true);
  });

  it.each([
    [7n, 7n],
    [7n, 6n],
    [7n, 9n],
    [-1n, 0n],
    [9223372036854775807n, 9223372036854775808n],
  ])('rejects invalid committed transitions', (original, current) => {
    expect(
      hasLogoutOutcomeRevision(
        'SESSION_LOGOUT',
        'LOGOUT_COMMITTED',
        original,
        current,
      ),
    ).toBe(false);
  });

  it.each([6n, 8n, 9n])('rejects changed pending revision', (current) => {
    expect(
      hasLogoutOutcomeRevision('SESSION_LOGOUT', 'PENDING', 7n, current),
    ).toBe(false);
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'PASSWORD_RESET',
    null,
  ])('rejects unrelated operation kind', (kind) => {
    expect(hasLogoutOutcomeRevision(kind, 'LOGOUT_COMMITTED', 7n, 8n)).toBe(
      false,
    );
  });

  it.each([
    'COMMITTED',
    'SESSION_COMMITTED',
    'REFRESH_ROTATED',
    'REPLAY_REVOKED',
    'ACKNOWLEDGED',
    'RECOVERED',
    null,
  ])('rejects unsupported outcome', (status) => {
    expect(hasLogoutOutcomeRevision('SESSION_LOGOUT', status, 7n, 8n)).toBe(
      false,
    );
  });

  it.each([7, '7', null, undefined, {}, -1n, 9223372036854775808n])(
    'rejects malformed revision evidence',
    (revision) => {
      expect(
        hasLogoutOutcomeRevision(
          'SESSION_LOGOUT',
          'LOGOUT_COMMITTED',
          revision,
          8n,
        ),
      ).toBe(false);

      expect(
        hasLogoutOutcomeRevision(
          'SESSION_LOGOUT',
          'LOGOUT_COMMITTED',
          7n,
          revision,
        ),
      ).toBe(false);
    },
  );
});

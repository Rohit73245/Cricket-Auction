import { describe, expect, it } from 'vitest';

import {
  classifyRefreshRecoveryOutcome,
} from './auth-refresh-recovery-outcome.policy.js';

describe('refresh recovery outcome classification', () => {
  const kinds = [
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ];

  const statuses = [
    'COMMITTED',
    'ACKNOWLEDGED',
    'RECOVERY_REQUIRED',
    'RECOVERED',
  ];

  for (const kind of kinds) {
    for (const status of statuses) {
      it(`classifies rotation: ${kind} ${status}`, () => {
        expect(classifyRefreshRecoveryOutcome(
          kind, status, 'REFRESH_ROTATED',
        )).toBe('ROTATED');
      });

      it(`classifies revocation: ${kind} ${status}`, () => {
        expect(classifyRefreshRecoveryOutcome(
          kind, status, 'REFRESH_REPLAY_REVOKED',
        )).toBe('REVOKED');
      });

      it(`rejects missing outcome: ${kind} ${status}`, () => {
        expect(classifyRefreshRecoveryOutcome(
          kind, status, null,
        )).toBe('UNAVAILABLE');
      });
    }
  }

  it.each([
    'PREPARED',
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'FAILED',
    'CANCELLED',
    'HANDED_OFF',
    null,
    undefined,
  ])('rejects ineligible status %s', (status) => {
    for (const kind of kinds) {
      for (const outcome of [
        'REFRESH_ROTATED',
        'REFRESH_REPLAY_REVOKED',
      ]) {
        expect(classifyRefreshRecoveryOutcome(
          kind, status, outcome,
        )).toBe('UNAVAILABLE');
      }
    }
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'GOOGLE_CHALLENGE',
    'SESSION_LOGOUT',
    'SESSION_RECOVERY',
    'PASSWORD_RESET',
    null,
    undefined,
  ])('rejects unrelated kind %s', (kind) => {
    expect(classifyRefreshRecoveryOutcome(
      kind, 'COMMITTED', 'REFRESH_ROTATED',
    )).toBe('UNAVAILABLE');

    expect(classifyRefreshRecoveryOutcome(
      kind, 'COMMITTED', 'REFRESH_REPLAY_REVOKED',
    )).toBe('UNAVAILABLE');
  });

  it.each([
    undefined,
    '',
    'UNKNOWN',
    'refresh_rotated',
    {},
    true,
  ])('rejects invalid outcome %s', (outcome) => {
    expect(classifyRefreshRecoveryOutcome(
      'SESSION_REFRESH', 'COMMITTED', outcome,
    )).toBe('UNAVAILABLE');
  });
});

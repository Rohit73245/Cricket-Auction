import { describe, expect, it } from 'vitest';

import {
  AUTH_OPERATION_RETENTION_PERIOD_MS,
  isAuthOperationRetentionEligible,
  type AuthOperationRetentionEvidence,
} from './auth-operation-retention.policy.js';

const DATABASE_NOW_MS = Date.parse('2026-12-18T12:00:00.000Z');
const CREATED_AT_MS =
  DATABASE_NOW_MS - AUTH_OPERATION_RETENTION_PERIOD_MS - 23 * 60 * 60 * 1000;
const EXPIRES_AT_MS = CREATED_AT_MS + 24 * 60 * 60 * 1000;
const CONFIRMED_AT_MS = CREATED_AT_MS + 60_000;
const COMMITTED_AT_MS = CREATED_AT_MS + 120_000;
const TERMINAL_AT_MS = DATABASE_NOW_MS - AUTH_OPERATION_RETENTION_PERIOD_MS;

function evidence(
  changes: Partial<AuthOperationRetentionEvidence> = {},
): AuthOperationRetentionEvidence {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'FAILED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 1n,
    createdAtMs: CREATED_AT_MS,
    expiresAtMs: EXPIRES_AT_MS,
    processingDeadlineAtMs: null,
    credentialConfirmedAtMs: CONFIRMED_AT_MS,
    accountCommittedAtMs: null,
    committedAtMs: null,
    acknowledgedAtMs: null,
    resolvedAtMs: TERMINAL_AT_MS,
    successorOperationId: null,
    userId: null,
    sessionId: null,
    hasProtectedReference: false,
    ...changes,
  };
}

describe('authentication operation retention policy', () => {
  it.each([
    ['FAILED email login', evidence()],
    [
      'CANCELLED prepared operation',
      evidence({
        kind: 'GOOGLE_CHALLENGE',
        status: 'CANCELLED',
        credentialConfirmedAtMs: null,
        resolvedAtMs: TERMINAL_AT_MS,
      }),
    ],
  ])('accepts consistent terminal evidence: %s', (_name, value) => {
    expect(isAuthOperationRetentionEligible(value, DATABASE_NOW_MS)).toBe(true);
  });

  it('does not delay retention when expiry is less than 30 days old', () => {
    const resolvedAtMs = TERMINAL_AT_MS;
    const createdAtMs = resolvedAtMs - 23 * 60 * 60 * 1000;

    expect(
      isAuthOperationRetentionEligible(
        evidence({
          createdAtMs,
          expiresAtMs: createdAtMs + 24 * 60 * 60 * 1000,
          credentialConfirmedAtMs: createdAtMs + 60_000,
          resolvedAtMs,
        }),
        DATABASE_NOW_MS,
      ),
    ).toBe(true);
  });

  it.each([
    'PREPARED',
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'RECOVERY_REQUIRED',
    'HANDED_OFF',
    'ACKNOWLEDGED',
    'RECOVERED',
  ])('retains non-retention status %s', (status) => {
    expect(
      isAuthOperationRetentionEligible(evidence({ status }), DATABASE_NOW_MS),
    ).toBe(false);
  });

  it('uses the inclusive exact 30-day UTC boundary', () => {
    expect(
      isAuthOperationRetentionEligible(
        evidence({ resolvedAtMs: TERMINAL_AT_MS }),
        DATABASE_NOW_MS,
      ),
    ).toBe(true);

    expect(
      isAuthOperationRetentionEligible(
        evidence({ resolvedAtMs: TERMINAL_AT_MS + 1 }),
        DATABASE_NOW_MS,
      ),
    ).toBe(false);

    expect(
      isAuthOperationRetentionEligible(
        evidence({ resolvedAtMs: TERMINAL_AT_MS - 1 }),
        DATABASE_NOW_MS,
      ),
    ).toBe(true);
  });

  it.each([
    ['unexpired operation', { expiresAtMs: DATABASE_NOW_MS + 1 }],
    ['missing terminal timestamp', { resolvedAtMs: null }],
    ['non-finite terminal timestamp', { resolvedAtMs: Number.NaN }],
    ['future terminal timestamp', { resolvedAtMs: DATABASE_NOW_MS + 1 }],
    ['pre-creation terminal timestamp', { resolvedAtMs: CREATED_AT_MS - 1 }],
    ['terminal at expiry', { resolvedAtMs: EXPIRES_AT_MS }],
    ['invalid recovery lifetime', { expiresAtMs: EXPIRES_AT_MS + 1 }],
    ['processing deadline retained', { processingDeadlineAtMs: CREATED_AT_MS }],
    ['future database time', { createdAtMs: DATABASE_NOW_MS + 1 }],
    ['protected relation', { hasProtectedReference: true }],
    ['unknown reference state', { hasProtectedReference: undefined }],
    ['successor link', { successorOperationId: 'successor-id' }],
    ['invalid database time', {}],
  ] as const)('fails closed for %s', (_name, changes) => {
    const now =
      _name === 'invalid database time' ? Number.NaN : DATABASE_NOW_MS;

    expect(isAuthOperationRetentionEligible(evidence(changes), now)).toBe(
      false,
    );
  });

  it.each([
    ['wrong failure kind', { kind: 'GOOGLE_LOGIN', status: 'FAILED' }],
    [
      'wrong refresh outcome',
      {
        kind: 'EMAIL_LOGIN',
        status: 'FAILED',
        refreshOutcome: 'REFRESH_REPLAY_REVOKED',
      },
    ],
    [
      'replay revocation',
      {
        kind: 'SESSION_REFRESH',
        status: 'RECOVERED',
        refreshOutcome: 'REFRESH_REPLAY_REVOKED',
        userId: 'user-id',
        sessionId: 'session-id',
        currentContextRevision: 2n,
        committedAtMs: COMMITTED_AT_MS,
        acknowledgedAtMs: null,
      },
    ],
    ['revision below original', { currentContextRevision: 0n }],
    ['missing original revision', { expectedContextRevision: null }],
    [
      'invalid cancellation evidence',
      {
        status: 'CANCELLED',
        kind: 'GOOGLE_CHALLENGE',
        credentialConfirmedAtMs: CONFIRMED_AT_MS,
      },
    ],
    [
      'failed operation with committed evidence',
      {
        status: 'FAILED',
        committedAtMs: COMMITTED_AT_MS,
      },
    ],
  ])('rejects inconsistent evidence: %s', (_name, changes) => {
    expect(
      isAuthOperationRetentionEligible(evidence(changes), DATABASE_NOW_MS),
    ).toBe(false);
  });

  it('does not use a different timestamp as terminal evidence', () => {
    expect(
      isAuthOperationRetentionEligible(
        evidence({
          resolvedAtMs: null,
          acknowledgedAtMs: TERMINAL_AT_MS,
          committedAtMs: COMMITTED_AT_MS,
          status: 'FAILED',
        }),
        DATABASE_NOW_MS,
      ),
    ).toBe(false);
  });
});

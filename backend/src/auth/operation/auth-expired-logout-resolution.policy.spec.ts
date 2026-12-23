import { describe, expect, it } from 'vitest';

import type {
  OperationAbandonmentSnapshot,
} from './auth-operation-abandonment.policy.js';

import {
  isExpiredLogoutResolutionCandidate,
} from './auth-expired-logout-resolution.policy.js';

const created = new Date('2026-12-21T12:00:00Z');
const expires = new Date('2026-12-22T12:00:00Z');
const confirmed = new Date('2026-12-21T12:01:00Z');
const now = new Date('2026-12-23T12:00:00Z');

function fixture(): OperationAbandonmentSnapshot {
  return {
    kind: 'SESSION_LOGOUT',
    status: 'PREPARED',
    expectedContextRevision: 4n,
    createdAt: created,
    expiresAt: expires,
    credentialConfirmedAt: confirmed,
    processingDeadlineAt: null,
    accountCommittedAt: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: null,
    userId: null,
    sessionId: null,
    successorOperationId: null,
    refreshOutcome: null,
    hasLinkedMutation: false,
  };
}

describe('expired logout preliminary eligibility', () => {
  it('accepts the exact expired prepared candidate', () => {
    expect(isExpiredLogoutResolutionCandidate(
      fixture(), 4n, now,
    )).toBe(true);
  });

  it('accepts the inclusive expiration boundary', () => {
    expect(isExpiredLogoutResolutionCandidate(
      fixture(), 4n, expires,
    )).toBe(true);
  });

  it('rejects a still-valid operation', () => {
    expect(isExpiredLogoutResolutionCandidate(
      fixture(), 4n,
      new Date(expires.getTime() - 1),
    )).toBe(false);
  });

  it.each([0n, 3n, 5n, 9223372036854775807n])(
    'rejects invalid or mismatched revision %s',
    (revision) => {
      expect(isExpiredLogoutResolutionCandidate(
        fixture(), revision, now,
      )).toBe(false);
    },
  );

  const rejected: Array<[
    string,
    Partial<OperationAbandonmentSnapshot>,
  ]> = [
    ['login', { kind: 'EMAIL_LOGIN' }],
    ['restore', { kind: 'SESSION_RESTORE' }],
    ['refresh', { kind: 'SESSION_REFRESH' }],
    ['processing', { status: 'PROCESSING' }],
    ['committed', { status: 'COMMITTED' }],
    ['acknowledged', { status: 'ACKNOWLEDGED' }],
    ['failed', { status: 'FAILED' }],
    ['unconfirmed', { credentialConfirmedAt: null }],
    ['late confirmation', { credentialConfirmedAt: expires }],
    ['early confirmation', {
      credentialConfirmedAt: new Date(created.getTime() - 1),
    }],
    ['processing deadline', { processingDeadlineAt: now }],
    ['account commitment', { accountCommittedAt: now }],
    ['commitment', { committedAt: now }],
    ['acknowledgement', { acknowledgedAt: now }],
    ['resolution', { resolvedAt: now }],
    ['bound user', { userId: 'unexpected' }],
    ['bound session', { sessionId: 'unexpected' }],
    ['successor', { successorOperationId: 'unexpected' }],
    ['refresh outcome', { refreshOutcome: 'REFRESH_ROTATED' }],
    ['linked mutation', { hasLinkedMutation: true }],
    ['invalid creation', { createdAt: new Date(NaN) }],
    ['invalid expiry', { expiresAt: new Date(NaN) }],
    ['invalid confirmation', {
      credentialConfirmedAt: new Date(NaN),
    }],
    ['reversed lifetime', { expiresAt: created }],
  ];

  it.each(rejected)('rejects %s', (_name, change) => {
    expect(isExpiredLogoutResolutionCandidate(
      { ...fixture(), ...change }, 4n, now,
    )).toBe(false);
  });

  it('rejects invalid current time', () => {
    expect(isExpiredLogoutResolutionCandidate(
      fixture(), 4n, new Date(NaN),
    )).toBe(false);
  });

  it('rejects revision overflow even when revisions match', () => {
    const revision = 9223372036854775807n;
    expect(isExpiredLogoutResolutionCandidate(
      { ...fixture(), expectedContextRevision: revision },
      revision, now,
    )).toBe(false);
  });
});

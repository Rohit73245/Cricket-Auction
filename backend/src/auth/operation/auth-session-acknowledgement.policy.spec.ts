import { describe, expect, it } from 'vitest';

import {
  classifySessionAcknowledgement,
  type SessionAcknowledgementSnapshot,
} from './auth-session-acknowledgement.policy.js';

const createdAt = new Date('2026-12-14T00:00:00.000Z');
const expiresAt = new Date(createdAt.getTime() + 86400000);
const confirmedAt = new Date(createdAt.getTime() + 1000);
const committedAt = new Date(createdAt.getTime() + 2000);
const now = new Date(createdAt.getTime() + 3000);

function fixture(
  changes: Partial<SessionAcknowledgementSnapshot> = {},
): SessionAcknowledgementSnapshot {
  return {
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 2n,
    createdAt,
    expiresAt,
    credentialConfirmedAt: confirmedAt,
    committedAt,
    acknowledgedAt: null,
    now,
    ...changes,
  };
}

describe('session acknowledgement eligibility', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
  ])('accepts committed %s structurally', (kind) => {
    expect(classifySessionAcknowledgement(
      fixture({ kind }),
    )).toBe('SESSION');
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('distinguishes outcomes for %s', (kind) => {
    expect(classifySessionAcknowledgement(fixture({
      kind,
      refreshOutcome: 'REFRESH_ROTATED',
    }))).toBe('SESSION');

    expect(classifySessionAcknowledgement(fixture({
      kind,
      refreshOutcome: 'REFRESH_REPLAY_REVOKED',
    }))).toBe('REVOKED');

    expect(classifySessionAcknowledgement(fixture({
      kind,
    }))).toBe('UNAVAILABLE');
  });

  it('allows structurally valid repeated acknowledgement', () => {
    expect(classifySessionAcknowledgement(fixture({
      status: 'ACKNOWLEDGED',
      acknowledgedAt: now,
    }))).toBe('SESSION');
  });

  const rejected: Partial<SessionAcknowledgementSnapshot>[] = [
    { kind: 'GOOGLE_CHALLENGE' },
    { kind: 'SESSION_LOGOUT' },
    { kind: 'PASSWORD_RESET' },
    { kind: 'SESSION_RECOVERY' },
    { status: 'PREPARED' },
    { status: 'PROCESSING' },
    { status: 'ACCOUNT_COMMITTED' },
    { status: 'RECOVERY_REQUIRED' },
    { status: 'RECOVERED' },
    { status: 'FAILED' },
    { status: 'CANCELLED' },
    { status: 'HANDED_OFF' },
    { currentContextRevision: 1n },
    { currentContextRevision: 3n },
    { currentContextRevision: '2' },
    { expectedContextRevision: -1n },
    { expectedContextRevision: 9223372036854775807n },
    { now: expiresAt },
    { now: new Date(createdAt.getTime() - 1) },
    { now: new Date(NaN) },
    { expiresAt: new Date(expiresAt.getTime() + 1) },
    { committedAt: null },
    { committedAt: createdAt },
    { committedAt: expiresAt },
    { committedAt: new Date(now.getTime() + 1) },
    { credentialConfirmedAt: null },
    { credentialConfirmedAt: new Date(createdAt.getTime() - 1) },
    { acknowledgedAt: now },
    { status: 'ACKNOWLEDGED', acknowledgedAt: null },
    { status: 'ACKNOWLEDGED', acknowledgedAt: confirmedAt },
    { status: 'ACKNOWLEDGED', acknowledgedAt: expiresAt },
    { refreshOutcome: 'REFRESH_ROTATED' },
    { refreshOutcome: 'REFRESH_REPLAY_REVOKED' },
  ];

  it.each(rejected.map((changes) => [changes]))(
    'rejects invalid evidence case %#',
    (changes) => {
      expect(classifySessionAcknowledgement(
        fixture(changes),
      )).toBe('UNAVAILABLE');
    },
  );
});

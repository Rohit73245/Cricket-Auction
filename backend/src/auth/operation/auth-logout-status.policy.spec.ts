import { describe, expect, it } from 'vitest';

import {
  classifyLogoutStatus,
  type LogoutStatusEvidence,
} from './auth-logout-status.policy.js';

const createdAt = new Date('2026-12-19T00:00:00.000Z');
const confirmedAt = new Date(createdAt.getTime() + 1000);
const committedAt = new Date(createdAt.getTime() + 2000);
const deadline = new Date(createdAt.getTime() + 30000);
const now = new Date(createdAt.getTime() + 40000);
const expiresAt = new Date(createdAt.getTime() + 86400000);

const pending: LogoutStatusEvidence = {
  kind: 'SESSION_LOGOUT',
  status: 'PREPARED',
  expectedContextRevision: 4n,
  currentContextRevision: 4n,
  requestedContextRevision: 4n,
  createdAt,
  expiresAt,
  credentialConfirmedAt: confirmedAt,
  processingDeadlineAt: null,
  committedAt: null,
  accountCommittedAt: null,
  acknowledgedAt: null,
  resolvedAt: null,
  successorOperationId: null,
  refreshOutcome: null,
  userId: null,
  sessionId: null,
  now,
};

const committed: LogoutStatusEvidence = {
  ...pending,
  status: 'COMMITTED',
  currentContextRevision: 5n,
  processingDeadlineAt: deadline,
  committedAt,
  userId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
};

describe('Dedicated logout status policy', () => {
  it('recognizes confirmed pending logout', () => {
    expect(classifyLogoutStatus(pending)).toBe('PENDING');
  });

  it('recognizes committed logout after processing deadline', () => {
    expect(classifyLogoutStatus(committed)).toBe('LOGOUT_COMMITTED');
  });

  const invalidPending: Array<[string, Partial<LogoutStatusEvidence>]> = [
    ['wrong kind', { kind: 'SESSION_REFRESH' }],
    ['unconfirmed', { credentialConfirmedAt: null }],
    ['processing', { status: 'PROCESSING' }],
    ['cancelled', { status: 'CANCELLED' }],
    ['failed', { status: 'FAILED' }],
    ['newer revision', { currentContextRevision: 5n }],
    ['stale request', { requestedContextRevision: 3n }],
    ['future request', { requestedContextRevision: 5n }],
    ['deadline present', { processingDeadlineAt: deadline }],
    ['session present', { sessionId: committed.sessionId }],
    ['user present', { userId: committed.userId }],
    ['commit present', { committedAt }],
    ['expired credential', { now: expiresAt }],
    ['invalid clock', { now: new Date(NaN) }],
    [
      'future confirmation',
      {
        credentialConfirmedAt: new Date(now.getTime() + 1),
      },
    ],
  ];

  it.each(invalidPending)('rejects pending evidence: %s', (_, changes) => {
    expect(classifyLogoutStatus({ ...pending, ...changes })).toBe(
      'UNAVAILABLE',
    );
  });

  const invalidCommitted: Array<[string, Partial<LogoutStatusEvidence>]> = [
    ['missing session', { sessionId: null }],
    ['missing user', { userId: null }],
    ['missing commit', { committedAt: null }],
    ['missing deadline', { processingDeadlineAt: null }],
    ['unadvanced revision', { currentContextRevision: 4n }],
    ['superseded revision', { currentContextRevision: 6n }],
    ['changed request', { requestedContextRevision: 5n }],
    ['expired recovery', { now: expiresAt }],
    ['commit at deadline', { committedAt: deadline }],
    ['commit before confirmation', { committedAt: createdAt }],
    ['future commit', { committedAt: new Date(now.getTime() + 1) }],
    ['acknowledgement', { acknowledgedAt: now }],
    ['account commit', { accountCommittedAt: confirmedAt }],
    ['resolution', { resolvedAt: now }],
    ['refresh outcome', { refreshOutcome: 'REFRESH_ROTATED' }],
    ['successor', { successorOperationId: committed.sessionId }],
    ['acknowledged status', { status: 'ACKNOWLEDGED' }],
    [
      'deadline exceeds lifetime',
      {
        processingDeadlineAt: new Date(expiresAt.getTime() + 1),
      },
    ],
  ];

  it.each(invalidCommitted)('rejects committed evidence: %s', (_, changes) => {
    expect(classifyLogoutStatus({ ...committed, ...changes })).toBe(
      'UNAVAILABLE',
    );
  });
});

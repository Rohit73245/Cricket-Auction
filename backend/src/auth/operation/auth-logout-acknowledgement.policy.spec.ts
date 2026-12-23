import { describe, expect, it } from 'vitest';

import { classifyLogoutAcknowledgement } from './auth-logout-acknowledgement.policy.js';

import type { LogoutStatusEvidence } from './auth-logout-status.policy.js';

const createdAt = new Date('2026-12-19T00:00:00.000Z');

const committed: LogoutStatusEvidence = {
  kind: 'SESSION_LOGOUT',
  status: 'COMMITTED',
  expectedContextRevision: 4n,
  currentContextRevision: 5n,
  requestedContextRevision: 4n,
  createdAt,
  expiresAt: new Date(createdAt.getTime() + 86400000),
  credentialConfirmedAt: new Date(createdAt.getTime() + 1000),
  processingDeadlineAt: new Date(createdAt.getTime() + 30000),
  committedAt: new Date(createdAt.getTime() + 2000),
  accountCommittedAt: null,
  acknowledgedAt: null,
  resolvedAt: null,
  successorOperationId: null,
  refreshOutcome: null,
  userId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  now: new Date(createdAt.getTime() + 40000),
};

const acknowledged: LogoutStatusEvidence = {
  ...committed,
  status: 'ACKNOWLEDGED',
  acknowledgedAt: new Date(createdAt.getTime() + 3000),
};

describe('Durable logout acknowledgement policy', () => {
  it('accepts exact committed logout evidence', () => {
    expect(classifyLogoutAcknowledgement(committed)).toBe('ACKNOWLEDGE');
  });

  it('accepts an exact acknowledgement retry', () => {
    expect(classifyLogoutAcknowledgement(acknowledged)).toBe(
      'ALREADY_ACKNOWLEDGED',
    );
  });

  const invalid: Array<[string, Partial<LogoutStatusEvidence>]> = [
    ['wrong kind', { kind: 'SESSION_REFRESH' }],
    ['pending operation', { status: 'PREPARED' }],
    ['processing operation', { status: 'PROCESSING' }],
    ['cancelled operation', { status: 'CANCELLED' }],
    ['failed operation', { status: 'FAILED' }],
    ['missing acknowledgement', { acknowledgedAt: null }],
    [
      'invalid acknowledgement',
      {
        acknowledgedAt: new Date(NaN),
      },
    ],
    [
      'acknowledgement before commit',
      {
        acknowledgedAt: createdAt,
      },
    ],
    [
      'future acknowledgement',
      {
        acknowledgedAt: new Date(acknowledged.now.getTime() + 1),
      },
    ],
    ['expired recovery', { now: acknowledged.expiresAt }],
    ['stale revision', { currentContextRevision: 4n }],
    ['superseded revision', { currentContextRevision: 6n }],
    [
      'incorrect original revision',
      {
        requestedContextRevision: 5n,
      },
    ],
    ['missing session', { sessionId: null }],
    ['missing user', { userId: null }],
    ['missing commit', { committedAt: null }],
    [
      'missing confirmation',
      {
        credentialConfirmedAt: null,
      },
    ],
    [
      'resolution evidence',
      {
        resolvedAt: acknowledged.now,
      },
    ],
    [
      'refresh evidence',
      {
        refreshOutcome: 'REFRESH_ROTATED',
      },
    ],
    [
      'successor evidence',
      {
        successorOperationId: acknowledged.sessionId,
      },
    ],
    [
      'account commitment',
      {
        accountCommittedAt: acknowledged.committedAt,
      },
    ],
  ];

  it.each(invalid)('rejects invalid acknowledgement: %s', (_, changes) => {
    expect(
      classifyLogoutAcknowledgement({
        ...acknowledged,
        ...changes,
      }),
    ).toBe('UNAVAILABLE');
  });

  it('rejects committed state with acknowledgement evidence', () => {
    expect(
      classifyLogoutAcknowledgement({
        ...committed,
        acknowledgedAt: acknowledged.acknowledgedAt,
      }),
    ).toBe('UNAVAILABLE');
  });

  it('does not modify the supplied evidence', () => {
    const evidence = Object.freeze({ ...acknowledged });
    const original = evidence.acknowledgedAt;

    expect(classifyLogoutAcknowledgement(evidence)).toBe(
      'ALREADY_ACKNOWLEDGED',
    );

    expect(evidence.acknowledgedAt).toBe(original);
    expect(evidence.status).toBe('ACKNOWLEDGED');
  });
});

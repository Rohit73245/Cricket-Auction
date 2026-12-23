import { describe, expect, it } from 'vitest';

import {
  matchesLogoutCompletionEvidence,
  type LogoutEvidenceBinding,
  type LogoutCompletionEvidence,
} from './auth-logout-evidence.policy.js';

const binding: LogoutEvidenceBinding = {
  operationId: '10000000-0000-4000-8000-000000000001',
  contextId: '20000000-0000-4000-8000-000000000002',
  userId: '30000000-0000-4000-8000-000000000003',
  sessionId: '40000000-0000-4000-8000-000000000004',
  originalRevision: 7n,
};

const other = '50000000-0000-4000-8000-000000000005';

const now = new Date('2026-12-19T00:00:03.000Z');

const evidence: LogoutCompletionEvidence = {
  ...binding,
  kind: 'SESSION_LOGOUT',
  status: 'LOGOUT_COMMITTED',
  currentRevision: 8n,
  sessionContextId: binding.contextId,
  sessionUserId: binding.userId,
  sessionIsAuthoritative: false,
  revokedAt: new Date('2026-12-19T00:00:01.000Z'),
  committedAt: new Date('2026-12-19T00:00:02.000Z'),
};

describe('durable logout completion evidence', () => {
  it('accepts exact committed revocation evidence', () => {
    expect(matchesLogoutCompletionEvidence(binding, evidence, now)).toBe(true);
  });

  it('accepts equal revocation and commitment timestamps', () => {
    expect(
      matchesLogoutCompletionEvidence(
        binding,
        {
          ...evidence,
          revokedAt: evidence.committedAt,
        },
        now,
      ),
    ).toBe(true);
  });

  const invalidEvidence: Partial<LogoutCompletionEvidence>[] = [
    { operationId: other },
    { contextId: other },
    { userId: other },
    { sessionId: other },
    { sessionContextId: other },
    { sessionUserId: other },
    { originalRevision: 6n },
    { currentRevision: 7n },
    { currentRevision: 9n },
    { currentRevision: -1n },
    { kind: 'SESSION_REFRESH' },
    { status: 'PENDING' },
    { status: 'SESSION_COMMITTED' },
    { status: 'FAILED' },
    { sessionIsAuthoritative: true },
    { revokedAt: null },
    { committedAt: null },
    { revokedAt: new Date(NaN) },
    { committedAt: new Date(NaN) },
    { revokedAt: new Date('2026-12-19T00:00:04Z') },
    { committedAt: new Date('2026-12-19T00:00:04Z') },
    { committedAt: new Date('2026-12-19T00:00:00Z') },
  ];

  it.each(invalidEvidence)(
    'rejects inconsistent evidence case %#',
    (change) => {
      expect(
        matchesLogoutCompletionEvidence(
          binding,
          { ...evidence, ...change },
          now,
        ),
      ).toBe(false);
    },
  );

  it.each(['operationId', 'contextId', 'userId', 'sessionId'] as const)(
    'rejects malformed expected %s',
    (field) => {
      expect(
        matchesLogoutCompletionEvidence(
          { ...binding, [field]: 'invalid' },
          { ...evidence, [field]: 'invalid' },
          now,
        ),
      ).toBe(false);
    },
  );

  it('rejects invalid database clock evidence', () => {
    expect(
      matchesLogoutCompletionEvidence(binding, evidence, new Date(NaN)),
    ).toBe(false);
  });

  it('rejects a newer expected context revision', () => {
    expect(
      matchesLogoutCompletionEvidence(
        { ...binding, originalRevision: 8n },
        evidence,
        now,
      ),
    ).toBe(false);
  });
});

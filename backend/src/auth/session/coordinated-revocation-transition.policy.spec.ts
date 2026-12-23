import { describe, expect, it } from 'vitest';

import { planRevokedAuthorityRelease } from './coordinated-revocation-transition.policy.js';

const USER = '10000000-0000-4000-8000-000000000001';
const SESSION = '20000000-0000-4000-8000-000000000002';
const CONTEXT = '30000000-0000-4000-8000-000000000003';
const OTHER = '40000000-0000-4000-8000-000000000004';

const now = new Date('2026-12-19T00:00:00.000Z');

const identity = Object.freeze({
  userId: USER,
  sessionId: SESSION,
});

const context = Object.freeze({
  id: CONTEXT,
  revision: 7n,
  status: 'ACTIVE',
  expiresAt: new Date(now.getTime() + 1000),
});

const session = Object.freeze({
  id: SESSION,
  userId: USER,
  browserContextId: CONTEXT,
  isContextAuthoritative: true,
  revokedAt: new Date(now.getTime() - 1000),
});

describe('revoked authority release planning', () => {
  it('plans exactly one revision advancement', () => {
    expect(
      planRevokedAuthorityRelease(identity, context, session, 7n, now),
    ).toEqual({
      kind: 'RELEASE_REVOKED_AUTHORITY',
      previousRevision: 7n,
      nextRevision: 8n,
    });
  });

  it.each([
    { revokedAt: null },
    { revokedAt: new Date(now.getTime() + 1) },
    { revokedAt: new Date(NaN) },
    { id: OTHER },
    { userId: OTHER },
    { browserContextId: OTHER },
    { browserContextId: null },
    { isContextAuthoritative: false },
  ])('rejects invalid session evidence %o', (patch) => {
    expect(
      planRevokedAuthorityRelease(
        identity,
        context,
        { ...session, ...patch },
        7n,
        now,
      ),
    ).toEqual({ kind: 'REJECTED' });
  });

  it.each([
    { id: OTHER },
    { revision: 8n },
    { status: 'REVOKED' },
    { status: 'PENDING' },
    { expiresAt: now },
    { expiresAt: new Date(now.getTime() - 1) },
    { expiresAt: new Date(NaN) },
  ])('rejects invalid context evidence %o', (patch) => {
    expect(
      planRevokedAuthorityRelease(
        identity,
        { ...context, ...patch },
        session,
        7n,
        now,
      ),
    ).toEqual({ kind: 'REJECTED' });
  });

  it('rejects invalid database time', () => {
    expect(
      planRevokedAuthorityRelease(
        identity,
        context,
        session,
        7n,
        new Date(NaN),
      ),
    ).toEqual({ kind: 'REJECTED' });
  });

  it('rejects revision overflow', () => {
    const revision = 9223372036854775807n;

    expect(
      planRevokedAuthorityRelease(
        identity,
        { ...context, revision },
        session,
        revision,
        now,
      ),
    ).toEqual({ kind: 'REJECTED' });
  });

  it('permits the final representable revision', () => {
    const revision = 9223372036854775806n;

    expect(
      planRevokedAuthorityRelease(
        identity,
        { ...context, revision },
        session,
        revision,
        now,
      ),
    ).toEqual({
      kind: 'RELEASE_REVOKED_AUTHORITY',
      previousRevision: revision,
      nextRevision: revision + 1n,
    });
  });

  it('accepts revocation at exact database time', () => {
    expect(
      planRevokedAuthorityRelease(
        identity,
        context,
        { ...session, revokedAt: now },
        7n,
        now,
      ).kind,
    ).toBe('RELEASE_REVOKED_AUTHORITY');
  });

  it('preserves original session and context evidence', () => {
    const revokedAt = session.revokedAt.getTime();

    planRevokedAuthorityRelease(identity, context, session, 7n, now);

    expect(session.revokedAt.getTime()).toBe(revokedAt);
    expect(session.isContextAuthoritative).toBe(true);
    expect(context.revision).toBe(7n);
  });
});

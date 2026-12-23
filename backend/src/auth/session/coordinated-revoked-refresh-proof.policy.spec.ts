import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  verifyLockedRevokedRefreshProof,
} from './coordinated-revoked-refresh-proof.policy.js';

const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const contextId = '33333333-3333-4333-8333-333333333333';

const identity = { userId, sessionId };

const context = {
  id: contextId,
  revision: 4n,
};

const revokedAt = new Date('2026-12-21T12:07:33.907Z');

const session = {
  id: sessionId,
  userId,
  browserContextId: contextId,
  isContextAuthoritative: true,
  revokedAt,
};

const hash = 'a'.repeat(64);
const slot = 'b'.repeat(64);

const verifiedRow = {
  sessionId,
  userId,
  contextId,
  revision: 4n,
  refreshGeneration: 1n,
  refreshCookieSlot: slot,
};

function setup(rows: unknown[] = [verifiedRow]) {
  const query = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

describe('revoked-only exact refresh credential proof', () => {
  it('verifies the exact retained revoked credential', async () => {
    const { tx, query } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx, identity, context, session, 4n, hash, slot,
      ),
    ).resolves.toBeUndefined();

    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    new Date(NaN),
  ])('rejects absent or invalid revocation evidence', async (value) => {
    const { tx, query } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx,
        identity,
        context,
        { ...session, revokedAt: value },
        4n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
  });

  it('rejects a different context revision', async () => {
    const { tx, query } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx, identity, context, session, 5n, hash, slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
  });

  it('rejects non-authoritative session evidence', async () => {
    const { tx } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx,
        identity,
        context,
        { ...session, isContextAuthoritative: false },
        4n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a different user', async () => {
    const { tx } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx,
        { ...identity, userId: contextId },
        context,
        session,
        4n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a different session', async () => {
    const { tx } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx,
        { ...identity, sessionId: contextId },
        context,
        session,
        4n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['', slot],
    ['invalid-hash', slot],
    [hash, ''],
    [hash, 'invalid-slot'],
  ])('rejects malformed retained credentials', async (h, s) => {
    const { tx, query } = setup();

    await expect(
      verifyLockedRevokedRefreshProof(
        tx, identity, context, session, 4n, h, s,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    [],
    [verifiedRow, verifiedRow],
    [{ ...verifiedRow, userId: contextId }],
    [{ ...verifiedRow, sessionId: contextId }],
    [{ ...verifiedRow, contextId: sessionId }],
    [{ ...verifiedRow, revision: 5n }],
    [{ ...verifiedRow, refreshGeneration: -1n }],
    [{ ...verifiedRow, refreshCookieSlot: 'c'.repeat(64) }],
  ].map((rows) => ({ rows })))('rejects missing, ambiguous or mismatched database proof', async ({ rows }) => {
    const { tx } = setup(rows);

    await expect(
      verifyLockedRevokedRefreshProof(
        tx, identity, context, session, 4n, hash, slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('uses revoked-only current-credential SQL predicates', async () => {
    const { tx, query } = setup();

    await verifyLockedRevokedRefreshProof(
      tx, identity, context, session, 4n, hash, slot,
    );

    const sql = query.mock.calls[0][0].join('?')
      .replace(/\s+/g, ' ');

    expect(sql).toContain('s."revokedAt" IS NOT NULL');
    expect(sql).toContain('s."revokedAt" = ?::timestamp');
    expect(sql).toContain('s."authorityReleasedAtRevision" IS NULL');
    expect(sql).toContain('s."lastUsedAt" <= s."revokedAt"');
    expect(sql).toContain('s."refreshTokenHash" = ?');
    expect(sql).toContain('s."refreshCookieSlot" = ?');
    expect(sql).toContain('s."isContextAuthoritative" = TRUE');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).not.toContain('AuthRefreshTokenHistory');
    expect(sql).not.toMatch(/\bUPDATE\b|\bINSERT\b|\bDELETE\b/);
    expect(query.mock.calls[0]).toContain(revokedAt);
    expect(query.mock.calls[0]).toContain(hash);
    expect(query.mock.calls[0]).toContain(slot);
  });
});

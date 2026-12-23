import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../generated/prisma/client.js';

import { verifyLockedRevocationCredential } from './coordinated-revocation-credential.policy.js';

const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const contextId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';

const hash = 'a'.repeat(64);
const slot = 'b'.repeat(64);

const identity = { userId, sessionId };

const context = {
  id: contextId,
  revision: 7n,
};

const session = {
  id: sessionId,
  userId,
  browserContextId: contextId,
  isContextAuthoritative: true,
};

const row = {
  sessionId,
  userId,
  contextId,
  revision: 7n,
  refreshGeneration: 2n,
  refreshCookieSlot: slot,
};

function fixture(rows: unknown = [row]) {
  const query = vi.fn().mockResolvedValue(rows);
  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

describe('verifyLockedRevocationCredential', () => {
  it('accepts the exact current authoritative credential', async () => {
    const { tx, query } = fixture();

    await expect(
      verifyLockedRevocationCredential(
        tx,
        identity,
        context,
        session,
        7n,
        hash,
        slot,
      ),
    ).resolves.toBeUndefined();

    expect(query).toHaveBeenCalledTimes(1);

    const sql = (query.mock.calls[0][0] as TemplateStringsArray).join('?');

    expect(sql).toContain('"refreshTokenHash" =');
    expect(sql).toContain('"refreshCookieSlot" =');
    expect(sql).toContain('"revokedAt" IS NULL');
    expect(sql).toContain('"isContextAuthoritative" = TRUE');
    expect(sql).toContain("c.status = 'ACTIVE'");
    expect(sql).toContain("AT TIME ZONE 'UTC'");
    expect(sql).not.toContain('AuthRefreshTokenHistory');
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
  });

  it.each([null, undefined, '', 'a'.repeat(63), 'g'.repeat(64)])(
    'rejects invalid refresh hash %s before querying',
    async (value) => {
      const { tx, query } = fixture();

      await expect(
        verifyLockedRevocationCredential(
          tx,
          identity,
          context,
          session,
          7n,
          value,
          slot,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([null, undefined, '', 'b'.repeat(63), 'B'.repeat(64)])(
    'rejects invalid cookie slot %s before querying',
    async (value) => {
      const { tx, query } = fixture();

      await expect(
        verifyLockedRevocationCredential(
          tx,
          identity,
          context,
          session,
          7n,
          hash,
          value,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...session, id: otherId },
    { ...session, userId: otherId },
    { ...session, browserContextId: otherId },
    { ...session, browserContextId: null },
    { ...session, isContextAuthoritative: false },
  ])('rejects mismatched locked session evidence', async (candidate) => {
    const { tx, query } = fixture();

    await expect(
      verifyLockedRevocationCredential(
        tx,
        identity,
        context,
        candidate,
        7n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
  });

  it('rejects stale revision before querying', async () => {
    const { tx, query } = fixture();

    await expect(
      verifyLockedRevocationCredential(
        tx,
        identity,
        context,
        session,
        6n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(query).not.toHaveBeenCalled();
  });

  it.each(
    [
      [],
      [row, row],
      [{ ...row, sessionId: otherId }],
      [{ ...row, userId: otherId }],
      [{ ...row, contextId: otherId }],
      [{ ...row, revision: 8n }],
      [{ ...row, refreshCookieSlot: 'c'.repeat(64) }],
      [{ ...row, refreshGeneration: -1n }],
      [{ ...row, refreshGeneration: 2 }],
      [{ ...row, refreshGeneration: 9223372036854775808n }],
    ].map((rows) => ({ rows })),
  )('rejects missing or inconsistent database evidence', async ({ rows }) => {
    const { tx } = fixture(rows);

    await expect(
      verifyLockedRevocationCredential(
        tx,
        identity,
        context,
        session,
        7n,
        hash,
        slot,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('propagates database failures without retrying', async () => {
    const { tx, query } = fixture();
    const error = new Error('Database unavailable');

    query.mockRejectedValue(error);

    await expect(
      verifyLockedRevocationCredential(
        tx,
        identity,
        context,
        session,
        7n,
        hash,
        slot,
      ),
    ).rejects.toBe(error);

    expect(query).toHaveBeenCalledTimes(1);
  });
});

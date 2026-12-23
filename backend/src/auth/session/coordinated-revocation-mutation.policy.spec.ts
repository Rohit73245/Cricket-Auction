import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../generated/prisma/client.js';

import { releaseLockedRevokedAuthority } from './coordinated-revocation-mutation.policy.js';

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

function fixture() {
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ id: SESSION }])
    .mockResolvedValueOnce([{ revision: 8n }]);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { query, tx };
}

function execute(tx: Prisma.TransactionClient) {
  return releaseLockedRevokedAuthority(tx, identity, context, session, 7n, now);
}

describe('transactional revoked authority release', () => {
  it('releases authority before advancing revision', async () => {
    const { query, tx } = fixture();

    await expect(execute(tx)).resolves.toBe(8n);

    expect(query).toHaveBeenCalledTimes(2);

    const first = Array.from(
      query.mock.calls[0]![0] as TemplateStringsArray,
    ).join('?');

    const second = Array.from(
      query.mock.calls[1]![0] as TemplateStringsArray,
    ).join('?');

    expect(first).toContain('UPDATE "AuthSession"');
    expect(second).toContain('UPDATE "AuthBrowserContext"');
    expect(first).toContain('"isContextAuthoritative" = FALSE');
    expect(second).toContain('revision = c.revision + 1');
  });

  it('rejects unrelated identity before database mutation', async () => {
    const { query, tx } = fixture();

    await expect(
      releaseLockedRevokedAuthority(
        tx,
        { ...identity, sessionId: OTHER },
        context,
        session,
        7n,
        now,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).not.toHaveBeenCalled();
  });

  it('rejects active session before database mutation', async () => {
    const { query, tx } = fixture();

    await expect(
      releaseLockedRevokedAuthority(
        tx,
        identity,
        context,
        { ...session, revokedAt: null },
        7n,
        now,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).not.toHaveBeenCalled();
  });

  it('rejects stale context revision', async () => {
    const { query, tx } = fixture();

    await expect(
      releaseLockedRevokedAuthority(tx, identity, context, session, 6n, now),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    { rows: [{ id: OTHER }] },
    { rows: [{ id: SESSION }, { id: OTHER }] },
  ])('rejects unexpected session mutation result %o', async ({ rows }) => {
    const { query, tx } = fixture();

    query.mockReset().mockResolvedValueOnce(rows);

    await expect(execute(tx)).rejects.toBeInstanceOf(ConflictException);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    { rows: [] },
    { rows: [{ revision: 7n }] },
    { rows: [{ revision: 9n }] },
    { rows: [{ revision: '8' }] },
    { rows: [{ revision: 8n }, { revision: 8n }] },
  ])('rejects unexpected revision result %o', async ({ rows }) => {
    const { query, tx } = fixture();

    query
      .mockReset()
      .mockResolvedValueOnce([{ id: SESSION }])
      .mockResolvedValueOnce(rows);

    await expect(execute(tx)).rejects.toBeInstanceOf(ConflictException);

    expect(query).toHaveBeenCalledTimes(2);
  });

  it('propagates first mutation database failure', async () => {
    const { query, tx } = fixture();

    const failure = new Error('Database failure');

    query.mockReset().mockRejectedValueOnce(failure);

    await expect(execute(tx)).rejects.toBe(failure);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('propagates second mutation database failure', async () => {
    const { query, tx } = fixture();

    const failure = new Error('Revision update failure');

    query
      .mockReset()
      .mockResolvedValueOnce([{ id: SESSION }])
      .mockRejectedValueOnce(failure);

    await expect(execute(tx)).rejects.toBe(failure);

    expect(query).toHaveBeenCalledTimes(2);
  });

  it('does not overwrite credentials or revocation time', async () => {
    const { query, tx } = fixture();

    await execute(tx);

    const sql = Array.from(
      query.mock.calls[0]![0] as TemplateStringsArray,
    ).join('?');

    const mutation = sql.split('SET')[1]!.split('FROM')[0]!;

    expect(mutation).not.toContain('"revokedAt"');
    expect(mutation).not.toContain('"refreshTokenHash"');
    expect(mutation).not.toContain('"refreshCookieSlot"');
    expect(mutation).not.toContain('"refreshGeneration"');
    expect(mutation).not.toContain('"expiresAt"');
    expect(mutation).not.toContain('"lastUsedAt"');
  });

  it('binds mutations to exact identity and revision', async () => {
    const { query, tx } = fixture();

    await execute(tx);

    for (const call of query.mock.calls) {
      const parameters = call.slice(1);

      expect(parameters).toContain(USER);
      expect(parameters).toContain(SESSION);
      expect(parameters).toContain(CONTEXT);
      expect(parameters).toContain(7n);
      expect(parameters).toContain(session.revokedAt);
      expect(parameters).toContain(context.expiresAt);
    }
  });

  it('rechecks authority and context expiry in SQL', async () => {
    const { query, tx } = fixture();

    await execute(tx);

    for (const call of query.mock.calls) {
      const sql = Array.from(call[0] as TemplateStringsArray).join('?');

      expect(sql).toContain('NOT EXISTS');
      expect(sql).toContain('c."expiresAt" > timing.now');
      expect(sql).toContain("c.status = 'ACTIVE'");
      expect(sql).toContain("AT TIME ZONE 'UTC'");
      expect(sql).toContain('s."revokedAt" IS NOT NULL');
    }
  });
});

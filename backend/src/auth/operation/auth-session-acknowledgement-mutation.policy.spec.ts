import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  acknowledgeLockedSessionOutcome,
  type LockedSessionAcknowledgementEvidence,
} from './auth-session-acknowledgement-mutation.policy.js';

const operationId = '10000000-0000-4000-8000-000000000001';
const contextId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const sessionId = '10000000-0000-4000-8000-000000000004';

const createdAt = new Date('2026-12-14T00:00:00.000Z');
const expiresAt = new Date(createdAt.getTime() + 86400000);
const confirmedAt = new Date(createdAt.getTime() + 1000);
const committedAt = new Date(createdAt.getTime() + 2000);
const now = new Date(createdAt.getTime() + 3000);

function fixture(
  changes: Partial<LockedSessionAcknowledgementEvidence> = {},
): LockedSessionAcknowledgementEvidence {
  return {
    operationId,
    contextId,
    userId,
    sessionId,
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

function database(rows: unknown = [{ id: operationId }]) {
  const query = vi.fn().mockResolvedValue(rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

describe('locked session acknowledgement mutation', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
  ])('accepts eligible %s evidence', async (kind) => {
    const { tx, query } = database();

    await expect(
      acknowledgeLockedSessionOutcome(
        tx,
        fixture({ kind }),
      ),
    ).resolves.toBeUndefined();

    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('distinguishes refresh outcomes for %s', async (kind) => {
    for (const refreshOutcome of [
      'REFRESH_ROTATED',
      'REFRESH_REPLAY_REVOKED',
    ]) {
      const { tx, query } = database();

      await expect(
        acknowledgeLockedSessionOutcome(
          tx,
          fixture({ kind, refreshOutcome }),
        ),
      ).resolves.toBeUndefined();

      expect(query).toHaveBeenCalledTimes(1);

      const args = query.mock.calls[0];

      expect(args).toContain(
        refreshOutcome === 'REFRESH_ROTATED'
          ? 'SESSION'
          : 'REVOKED',
      );
    }
  });

  it('accepts eligible repeated acknowledgement', async () => {
    const { tx, query } = database();

    await acknowledgeLockedSessionOutcome(
      tx,
      fixture({
        status: 'ACKNOWLEDGED',
        acknowledgedAt: now,
      }),
    );

    expect(query).toHaveBeenCalledTimes(1);
  });

  const invalid: Partial<LockedSessionAcknowledgementEvidence>[] = [
    { operationId: '' },
    { contextId: '' },
    { userId: '' },
    { sessionId: '' },
    { operationId: 'invalid' },
    { contextId: 'invalid' },
    { userId: 'invalid' },
    { sessionId: 'invalid' },
    { status: 'PREPARED' },
    { status: 'PROCESSING' },
    { status: 'ACCOUNT_COMMITTED' },
    { status: 'RECOVERY_REQUIRED' },
    { status: 'RECOVERED' },
    { status: 'HANDED_OFF' },
    { kind: 'GOOGLE_CHALLENGE' },
    { kind: 'SESSION_LOGOUT' },
    { kind: 'PASSWORD_RESET' },
    { kind: 'SESSION_RECOVERY' },
    { kind: 'SESSION_REFRESH' },
    { kind: 'SESSION_RESTORE' },
    { currentContextRevision: 1n },
    { currentContextRevision: 3n },
    { expectedContextRevision: -1n },
    { now: expiresAt },
    { committedAt: null },
    { credentialConfirmedAt: null },
    { acknowledgedAt: now },
    { refreshOutcome: 'REFRESH_ROTATED' },
    { refreshOutcome: 'REFRESH_REPLAY_REVOKED' },
  ];

  it.each(invalid.map((changes) => [changes]))(
    'rejects invalid evidence case %# before SQL',
    async (changes) => {
      const { tx, query } = database();

      await expect(
        acknowledgeLockedSessionOutcome(
          tx,
          fixture(changes),
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([
    { rows: [] },
    { rows: [{ id: contextId }] },
    { rows: [{ id: operationId }, { id: operationId }] },
    { rows: [{}] },
  ])('rejects unexpected database result %#', async ({ rows }) => {
    const { tx, query } = database(rows);

    await expect(
      acknowledgeLockedSessionOutcome(tx, fixture()),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('propagates database failure for transaction rollback', async () => {
    const { tx, query } = database();

    const error = new Error('Injected database failure');

    query.mockRejectedValueOnce(error);

    await expect(
      acknowledgeLockedSessionOutcome(tx, fixture()),
    ).rejects.toBe(error);
  });

  it('binds all four identifiers and both revisions', async () => {
    const { tx, query } = database();

    await acknowledgeLockedSessionOutcome(tx, fixture());

    const args = query.mock.calls[0];

    for (const value of [
      operationId,
      contextId,
      userId,
      sessionId,
      1n,
      2n,
    ]) {
      expect(args).toContain(value);
    }
  });

  it('updates only the operation with UTC timing', async () => {
    const { tx, query } = database();

    await acknowledgeLockedSessionOutcome(tx, fixture());

    const sql = Array.from(
      query.mock.calls[0][0] as TemplateStringsArray,
    ).join('?');

    expect(sql).toContain('UPDATE "AuthOperation"');
    expect(sql).toContain("AT TIME ZONE 'UTC'");
    expect(sql).toContain('"refreshOutcome"');
    expect(sql).toContain('"isContextAuthoritative"');
    expect(sql).toContain('"rotationOperationId"');
    expect(sql).not.toContain('UPDATE "AuthSession"');
    expect(sql).not.toContain('UPDATE "AuthBrowserContext"');
    expect(sql).not.toContain('INSERT INTO');
  });
});

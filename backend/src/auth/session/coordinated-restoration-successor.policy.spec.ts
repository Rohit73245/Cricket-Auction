import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  verifyLockedRestorationSuccessor,
  type RestorationSuccessorEvidence,
} from './coordinated-restoration-successor.policy.js';

const CONTEXT = '10000000-0000-4000-8000-000000000001';
const ORIGINAL = '10000000-0000-4000-8000-000000000002';
const SUCCESSOR = '10000000-0000-4000-8000-000000000003';
const USER = '10000000-0000-4000-8000-000000000004';
const SESSION = '10000000-0000-4000-8000-000000000005';
const OTHER = '10000000-0000-4000-8000-000000000006';

function evidence(): RestorationSuccessorEvidence {
  return Object.freeze({
    contextId: CONTEXT,
    successorOperationId: SUCCESSOR,
    originalRevision: 1n,
    currentRevision: 3n,
    predecessor: Object.freeze({
      operationId: ORIGINAL,
      userId: USER,
      sessionId: SESSION,
    }),
  });
}

function fixture(rows: unknown = [{ id: SUCCESSOR }]) {
  const query = vi.fn(async (..._args: unknown[]) => rows);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

describe('Durable restoration successor verification', () => {
  it('accepts exactly one verified successor', async () => {
    const f = fixture();

    await expect(
      verifyLockedRestorationSuccessor(f.tx, evidence()),
    ).resolves.toBeUndefined();

    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it.each([
    { rows: [] },
    { rows: [{ id: OTHER }] },
    { rows: [{ id: SUCCESSOR }, { id: SUCCESSOR }] },
    { rows: [{}] },
  ])('rejects invalid database evidence %#', async ({ rows }) => {
    const f = fixture(rows);

    await expect(
      verifyLockedRestorationSuccessor(f.tx, evidence()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    { contextId: 'invalid' },
    { successorOperationId: 'invalid' },
    { successorOperationId: ORIGINAL },
    { originalRevision: 0n },
    { originalRevision: -1n },
    { currentRevision: 1n },
    { currentRevision: 2n },
    { currentRevision: 4n },
  ])('rejects invalid identity or revision %#', async changes => {
    const f = fixture();

    await expect(
      verifyLockedRestorationSuccessor(
        f.tx,
        { ...evidence(), ...changes },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it.each([
    { operationId: 'invalid' },
    { userId: 'invalid' },
    { sessionId: 'invalid' },
  ])('rejects invalid predecessor identity %#', async changes => {
    const f = fixture();
    const original = evidence();

    await expect(
      verifyLockedRestorationSuccessor(f.tx, {
        ...original,
        predecessor: {
          ...original.predecessor,
          ...changes,
        },
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('binds all exact identities and revisions', async () => {
    const f = fixture();

    await verifyLockedRestorationSuccessor(f.tx, evidence());

    const values = f.query.mock.calls[0].slice(1);

    expect(values).toEqual(expect.arrayContaining([
      ORIGINAL,
      SUCCESSOR,
      CONTEXT,
      USER,
      SESSION,
      1n,
      2n,
      3n,
    ]));
  });

  it('requires durable creation and rotation relationships', async () => {
    const f = fixture();

    await verifyLockedRestorationSuccessor(f.tx, evidence());

    const sql = String(
      (f.query.mock.calls[0][0] as readonly string[]).join('?'),
    );

    expect(sql).toContain('s."creationOperationId" = original.id');
    expect(sql).toContain('h."rotationOperationId" = successor.id');
    expect(sql).toContain('h."sessionId" = s.id');
    expect(sql).toContain('original.status = \'ACKNOWLEDGED\'');
    expect(sql).toContain('s."refreshGeneration" = 1');
    expect(sql).toContain('h."refreshGeneration" = 0');
    expect(sql).toContain('s."revokedAt" IS NULL');
    expect(sql).toContain('REFRESH_ROTATED');
  });

  it('does not mutate supplied evidence', async () => {
    const f = fixture();
    const original = evidence();

    await verifyLockedRestorationSuccessor(f.tx, original);

    expect(original).toEqual(evidence());
    expect(Object.isFrozen(original)).toBe(true);
    expect(Object.isFrozen(original.predecessor)).toBe(true);
  });

  it('propagates database failure to the transaction caller', async () => {
    const f = fixture();

    f.query.mockRejectedValueOnce(new Error('database failure'));

    await expect(
      verifyLockedRestorationSuccessor(f.tx, evidence()),
    ).rejects.toThrow('database failure');
  });
});

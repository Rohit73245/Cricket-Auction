import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  AUTH_OPERATION_RETENTION_BATCH_SIZE,
  AuthOperationRetentionService,
} from './auth-operation-retention.service.js';

const OPERATION_ID = '10000000-0000-4000-8000-000000000001';
const CONTEXT_ID = '10000000-0000-4000-8000-000000000002';
const NOW_MS = Date.parse('2026-12-18T12:00:00.000Z');
const CREATED_AT_MS = NOW_MS - 32 * 24 * 60 * 60 * 1000;
const EXPIRES_AT_MS = CREATED_AT_MS + 24 * 60 * 60 * 1000;
const RESOLVED_AT_MS = CREATED_AT_MS + 60_000;

function snapshot(changes: Record<string, unknown> = {}) {
  return {
    kind: 'GOOGLE_CHALLENGE',
    status: 'CANCELLED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 1n,
    createdAtMs: BigInt(CREATED_AT_MS),
    expiresAtMs: BigInt(EXPIRES_AT_MS),
    processingDeadlineAtMs: null,
    credentialConfirmedAtMs: null,
    accountCommittedAtMs: null,
    committedAtMs: null,
    acknowledgedAtMs: null,
    resolvedAtMs: BigInt(RESOLVED_AT_MS),
    successorOperationId: null,
    userId: null,
    sessionId: null,
    hasProtectedReference: false,
    nowMs: BigInt(NOW_MS),
    ...changes,
  };
}

function fixture() {
  const queryTexts: string[] = [];
  const queryValues: unknown[][] = [];
  let contextBusy = false;
  let operationBusy = false;
  let protectedReference = false;
  let transactionFailure: Error | null = null;

  const tx = {
    $executeRaw: vi.fn(async () => 0),
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      queryTexts.push(sql);

      if (sql.includes('FROM "AuthBrowserContext"')) {
        return contextBusy ? [] : [{ id: CONTEXT_ID }];
      }

      if (
        sql.includes('FROM "AuthOperation"') &&
        sql.includes('FOR UPDATE SKIP LOCKED')
      ) {
        return operationBusy ? [] : [{ id: OPERATION_ID }];
      }

      if (sql.includes('WITH boundary')) {
        return [
          {
            ...snapshot({
              hasProtectedReference: protectedReference,
            }),
          },
        ];
      }

      if (sql.includes('DELETE FROM "AuthOperation"')) {
        return [{ id: OPERATION_ID }];
      }

      throw new Error('Unexpected retention transaction query.');
    }),
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) => {
      if (transactionFailure) {
        throw transactionFailure;
      }

      return callback(tx);
    },
  );

  const discover = vi.fn(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queryTexts.push(strings.join(' '));
      queryValues.push(values);
      return [
        {
          id: OPERATION_ID,
          contextId: CONTEXT_ID,
        },
      ];
    },
  );

  const service = new AuthOperationRetentionService({
    $queryRaw: discover,
    $transaction: transaction,
  } as unknown as PrismaService);

  return {
    service,
    queryTexts,
    queryValues,
    discover,
    transaction,
    tx,
    set contextBusy(value: boolean) {
      contextBusy = value;
    },
    set operationBusy(value: boolean) {
      operationBusy = value;
    },
    set protectedReference(value: boolean) {
      protectedReference = value;
    },
    set transactionFailure(value: Error | null) {
      transactionFailure = value;
    },
  };
}

describe('authentication operation retention service', () => {
  it('runs a genuinely read-only, observational dry run', async () => {
    const f = fixture();

    await expect(f.service.dryRun(1)).resolves.toEqual({
      observational: true,
      batchLimit: 1,
      eligibleCandidates: 1,
      batchLimitReached: true,
    });

    expect(f.discover).toHaveBeenCalledOnce();
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.queryTexts[0]).toContain(
      'ORDER BY completion.terminal_at ASC, o.id ASC',
    );
    expect(f.queryTexts[0]).toContain('LIMIT');
  });

  it('uses a millisecond-aligned UTC cutoff and excludes success states', async () => {
    const f = fixture();

    await f.service.dryRun(1);

    expect(f.queryTexts[0]).toContain(
      'extract(epoch FROM clock_timestamp()) * 1000',
    );
    expect(f.queryTexts[0]).toContain("o.status IN ('FAILED', 'CANCELLED')");
    expect(f.queryTexts[0]).not.toContain("INTERVAL '29 days'");
  });

  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    AUTH_OPERATION_RETENTION_BATCH_SIZE + 1,
  ])('rejects invalid batch limits (%s) before querying', async (limit) => {
    const f = fixture();

    await expect(f.service.dryRun(limit)).rejects.toThrow(RangeError);

    expect(f.discover).not.toHaveBeenCalled();
  });

  it('uses the hard maximum of 500 for default requests', async () => {
    const f = fixture();

    await f.service.dryRun();

    expect(f.queryTexts[0]).toContain('LIMIT');
    expect(f.queryTexts[0]).toContain('INTERVAL');
    expect(f.queryValues[0]).toContain(500);
  });

  it('locks context before operation and deletes only the operation', async () => {
    const f = fixture();

    await expect(
      f.service.deleteExpiredCompletedOperations(1),
    ).resolves.toEqual({
      batchLimit: 1,
      discoveredCandidates: 1,
      deletedOperations: 1,
      skippedBusyCandidates: 0,
      retainedChangedCandidates: 0,
    });

    const contextLock = f.queryTexts.findIndex((sql) =>
      sql.includes('FROM "AuthBrowserContext"'),
    );
    const operationLock = f.queryTexts.findIndex(
      (sql) =>
        sql.includes('FOR UPDATE SKIP LOCKED') &&
        sql.includes('FROM "AuthOperation"'),
    );
    const deletion = f.queryTexts.findIndex((sql) =>
      sql.includes('DELETE FROM "AuthOperation"'),
    );

    expect(contextLock).toBeGreaterThan(-1);
    expect(operationLock).toBeGreaterThan(contextLock);
    expect(deletion).toBeGreaterThan(operationLock);
    expect(f.tx.$executeRaw).toHaveBeenCalledOnce();
  });

  it('skips a busy context without attempting an operation lock', async () => {
    const f = fixture();
    f.contextBusy = true;

    await expect(
      f.service.deleteExpiredCompletedOperations(1),
    ).resolves.toMatchObject({
      deletedOperations: 0,
      skippedBusyCandidates: 1,
    });

    expect(
      f.queryTexts.some(
        (sql) =>
          sql.includes('FROM "AuthOperation"') &&
          sql.includes('FOR UPDATE SKIP LOCKED'),
      ),
    ).toBe(false);
  });

  it('retains a candidate whose references changed after discovery', async () => {
    const f = fixture();
    f.protectedReference = true;

    await expect(
      f.service.deleteExpiredCompletedOperations(1),
    ).resolves.toMatchObject({
      deletedOperations: 0,
      retainedChangedCandidates: 1,
    });

    expect(
      f.queryTexts.some((sql) => sql.includes('DELETE FROM "AuthOperation"')),
    ).toBe(false);
  });

  it('surfaces transaction failures and does not continue as success', async () => {
    const f = fixture();
    const failure = new Error('database transaction failed');
    f.transactionFailure = failure;

    await expect(f.service.deleteExpiredCompletedOperations(1)).rejects.toBe(
      failure,
    );
  });
});

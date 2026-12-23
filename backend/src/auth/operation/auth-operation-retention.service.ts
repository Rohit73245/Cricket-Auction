import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';

import { PrismaService } from '../../prisma.service.js';

import {
  isAuthOperationRetentionEligible,
  type AuthOperationRetentionEvidence,
} from './auth-operation-retention.policy.js';

export const AUTH_OPERATION_RETENTION_BATCH_SIZE = 500;

const TRANSACTION_OPTIONS = Object.freeze({
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5000,
  timeout: 10000,
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRetentionTransientConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }

  if (error.code === 'P2034') {
    return true;
  }

  if (error.code !== 'P2010') {
    return false;
  }

  const directCode = error.meta?.code;
  const nestedCode = (
    error.meta?.driverAdapterError as
      | {
          cause?: { originalCode?: string };
        }
      | undefined
  )?.cause?.originalCode;

  const transient = (code: unknown): boolean =>
    code === '55P03' || code === '40001';

  if (
    directCode !== undefined &&
    nestedCode !== undefined &&
    directCode !== nestedCode
  ) {
    return false;
  }

  return transient(directCode) || transient(nestedCode);
}

const NO_PROTECTED_REFERENCES = Prisma.sql`
  o."successorOperationId" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthSession" AS s
    WHERE s."creationOperationId" = o.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthRefreshTokenHistory" AS h
    WHERE h."rotationOperationId" = o.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthGoogleChallenge" AS g
    WHERE g."operationId" = o.id
       OR g."consumptionOperationId" = o.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthGoogleEnrollment" AS e
    WHERE e."operationId" = o.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthPreparationRequest" AS p
    WHERE p."operationId" = o.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "AuthOperation" AS predecessor
    WHERE predecessor."successorOperationId" = o.id
  )
`;

type CleanupCandidate = Readonly<{
  id: string;
  contextId: string;
}>;

type RetentionSnapshotRow = AuthOperationRetentionEvidence &
  Readonly<{
    nowMs: bigint;
  }>;

export type AuthOperationRetentionDryRun = Readonly<{
  observational: true;
  batchLimit: number;
  eligibleCandidates: number;
  batchLimitReached: boolean;
}>;

export type AuthOperationRetentionResult = Readonly<{
  batchLimit: number;
  discoveredCandidates: number;
  deletedOperations: number;
  skippedBusyCandidates: number;
  retainedChangedCandidates: number;
}>;

type CandidateOutcome = 'DELETED' | 'BUSY' | 'CHANGED';

function isValidBatchLimit(limit: unknown): limit is number {
  return (
    typeof limit === 'number' &&
    Number.isSafeInteger(limit) &&
    limit > 0 &&
    limit <= AUTH_OPERATION_RETENTION_BATCH_SIZE
  );
}

function retentionUnavailable(): Error {
  return new Error('Authentication operation retention unavailable.');
}

function epochMillis(value: unknown): number | null {
  if (typeof value !== 'bigint') {
    return null;
  }

  const millis = Number(value);

  return Number.isSafeInteger(millis) ? millis : null;
}

function requiredEpochMillis(value: unknown): number {
  return epochMillis(value) ?? Number.NaN;
}

function optionalEpochMillis(value: unknown): number | null {
  return value === null ? null : (epochMillis(value) ?? Number.NaN);
}

@Injectable()
export class AuthOperationRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async dryRun(
    batchLimit = AUTH_OPERATION_RETENTION_BATCH_SIZE,
  ): Promise<AuthOperationRetentionDryRun> {
    this.validateBatchLimit(batchLimit);
    const candidates = await this.findCandidates(batchLimit);

    return Object.freeze({
      observational: true,
      batchLimit,
      eligibleCandidates: candidates.length,
      batchLimitReached: candidates.length === batchLimit,
    });
  }

  async deleteExpiredCompletedOperations(
    batchLimit = AUTH_OPERATION_RETENTION_BATCH_SIZE,
  ): Promise<AuthOperationRetentionResult> {
    this.validateBatchLimit(batchLimit);

    const candidates = await this.findCandidates(batchLimit);
    let deletedOperations = 0;
    let skippedBusyCandidates = 0;
    let retainedChangedCandidates = 0;

    for (const candidate of candidates) {
      const outcome = await this.deleteCandidate(candidate).catch(
        (error: unknown) => {
          if (isRetentionTransientConflict(error)) {
            return 'BUSY' as const;
          }

          throw error;
        },
      );

      if (outcome === 'DELETED') {
        deletedOperations += 1;
      } else if (outcome === 'BUSY') {
        skippedBusyCandidates += 1;
      } else {
        retainedChangedCandidates += 1;
      }
    }

    return Object.freeze({
      batchLimit,
      discoveredCandidates: candidates.length,
      deletedOperations,
      skippedBusyCandidates,
      retainedChangedCandidates,
    });
  }

  private validateBatchLimit(limit: unknown): asserts limit is number {
    if (!isValidBatchLimit(limit)) {
      throw new RangeError(
        'Retention batch limit must be an integer from 1 to 500.',
      );
    }
  }

  private async findCandidates(
    batchLimit: number,
  ): Promise<CleanupCandidate[]> {
    const rows = await this.prisma.$queryRaw<
      Array<Readonly<{ id: unknown; contextId: unknown }>>
    >`
      WITH boundary AS (
        SELECT to_timestamp(
          floor(
            extract(epoch FROM clock_timestamp()) * 1000
          ) / 1000
        ) AT TIME ZONE 'UTC' AS database_now
      )
      SELECT o.id, o."contextId"
      FROM "AuthOperation" AS o
      INNER JOIN "AuthBrowserContext" AS c
        ON c.id = o."contextId"
      CROSS JOIN boundary
      CROSS JOIN LATERAL (
        SELECT o."resolvedAt" AS terminal_at
      ) AS completion
      WHERE o.status IN ('FAILED', 'CANCELLED')
        AND o."contextId" IS NOT NULL
        AND o."expectedContextRevision" IS NOT NULL
        AND o."expectedContextRevision" >= 0
        AND isfinite(o."createdAt")
        AND isfinite(o."expiresAt")
        AND o."expiresAt" =
          o."createdAt" + INTERVAL '24 hours'
        AND o."expiresAt" <= boundary.database_now
        AND c.revision >= o."expectedContextRevision"
        AND isfinite(completion.terminal_at)
        AND completion.terminal_at >= o."createdAt"
        AND completion.terminal_at < o."expiresAt"
        AND completion.terminal_at <=
          boundary.database_now - INTERVAL '30 days'
        AND o."processingDeadlineAt" IS NULL
        AND ${NO_PROTECTED_REFERENCES}
        AND (
          (
            o.status = 'FAILED'
            AND o.kind = 'EMAIL_LOGIN'
            AND o."credentialConfirmedAt" IS NOT NULL
            AND isfinite(o."credentialConfirmedAt")
            AND o."credentialConfirmedAt" >= o."createdAt"
            AND o."credentialConfirmedAt" < o."expiresAt"
            AND o."resolvedAt" >= o."credentialConfirmedAt"
            AND o."accountCommittedAt" IS NULL
            AND o."committedAt" IS NULL
            AND o."acknowledgedAt" IS NULL
            AND o."userId" IS NULL
            AND o."sessionId" IS NULL
            AND o."refreshOutcome" IS NULL
          )
          OR (
            o.status = 'CANCELLED'
            AND o.kind IN (
              'EMAIL_LOGIN',
              'GOOGLE_CHALLENGE',
              'GOOGLE_LOGIN',
              'SESSION_REFRESH',
              'SESSION_RESTORE'
            )
            AND o."credentialConfirmedAt" IS NULL
            AND o."accountCommittedAt" IS NULL
            AND o."committedAt" IS NULL
            AND o."acknowledgedAt" IS NULL
            AND o."userId" IS NULL
            AND o."sessionId" IS NULL
            AND o."refreshOutcome" IS NULL
          )
        )
      ORDER BY completion.terminal_at ASC, o.id ASC
      LIMIT ${batchLimit}
    `;

    if (!Array.isArray(rows) || rows.length > batchLimit) {
      throw retentionUnavailable();
    }

    const seen = new Set<string>();
    const candidates: CleanupCandidate[] = [];

    for (const row of rows) {
      if (
        !row ||
        typeof row.id !== 'string' ||
        !UUID_PATTERN.test(row.id) ||
        typeof row.contextId !== 'string' ||
        !UUID_PATTERN.test(row.contextId) ||
        seen.has(row.id)
      ) {
        throw retentionUnavailable();
      }

      seen.add(row.id);
      candidates.push(
        Object.freeze({
          id: row.id,
          contextId: row.contextId,
        }),
      );
    }

    return candidates;
  }

  private async deleteCandidate(
    candidate: CleanupCandidate,
  ): Promise<CandidateOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
          SET LOCAL lock_timeout = '3s'
        `;

      const contextLock = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "AuthBrowserContext"
          WHERE id = ${candidate.contextId}::uuid
          FOR UPDATE SKIP LOCKED
        `;

      if (contextLock.length === 0) {
        return 'BUSY';
      }

      if (
        contextLock.length !== 1 ||
        contextLock[0]?.id !== candidate.contextId
      ) {
        throw retentionUnavailable();
      }

      const operationLock = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "AuthOperation"
          WHERE id = ${candidate.id}::uuid
            AND "contextId" = ${candidate.contextId}::uuid
          FOR UPDATE SKIP LOCKED
        `;

      if (operationLock.length === 0) {
        return 'CHANGED';
      }

      if (operationLock.length !== 1 || operationLock[0]?.id !== candidate.id) {
        throw retentionUnavailable();
      }

      const snapshots = await tx.$queryRaw<RetentionSnapshotRow[]>`
          WITH boundary AS (
            SELECT floor(
              extract(epoch FROM clock_timestamp()) * 1000
            )::bigint AS now_ms
          )
          SELECT
            o.kind,
            o.status,
            o."refreshOutcome" AS "refreshOutcome",
            o."expectedContextRevision"
              AS "expectedContextRevision",
            c.revision AS "currentContextRevision",
            CASE
              WHEN isfinite(o."createdAt") THEN floor(
                extract(epoch FROM (
                  o."createdAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "createdAtMs",
            CASE
              WHEN isfinite(o."expiresAt") THEN floor(
                extract(epoch FROM (
                  o."expiresAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "expiresAtMs",
            CASE
              WHEN o."processingDeadlineAt" IS NULL THEN NULL
              WHEN isfinite(o."processingDeadlineAt") THEN floor(
                extract(epoch FROM (
                  o."processingDeadlineAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "processingDeadlineAtMs",
            CASE
              WHEN o."credentialConfirmedAt" IS NULL THEN NULL
              WHEN isfinite(o."credentialConfirmedAt") THEN floor(
                extract(epoch FROM (
                  o."credentialConfirmedAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "credentialConfirmedAtMs",
            CASE
              WHEN o."accountCommittedAt" IS NULL THEN NULL
              WHEN isfinite(o."accountCommittedAt") THEN floor(
                extract(epoch FROM (
                  o."accountCommittedAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "accountCommittedAtMs",
            CASE
              WHEN o."committedAt" IS NULL THEN NULL
              WHEN isfinite(o."committedAt") THEN floor(
                extract(epoch FROM (
                  o."committedAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "committedAtMs",
            CASE
              WHEN o."acknowledgedAt" IS NULL THEN NULL
              WHEN isfinite(o."acknowledgedAt") THEN floor(
                extract(epoch FROM (
                  o."acknowledgedAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "acknowledgedAtMs",
            CASE
              WHEN o."resolvedAt" IS NULL THEN NULL
              WHEN isfinite(o."resolvedAt") THEN floor(
                extract(epoch FROM (
                  o."resolvedAt" AT TIME ZONE 'UTC'
                )) * 1000
              )::bigint
              ELSE '-9223372036854775808'::bigint
            END AS "resolvedAtMs",
            o."successorOperationId"
              AS "successorOperationId",
            o."userId"::text AS "userId",
            o."sessionId"::text AS "sessionId",
            NOT (${NO_PROTECTED_REFERENCES})
              AS "hasProtectedReference",
            boundary.now_ms AS "nowMs"
          FROM "AuthOperation" AS o
          INNER JOIN "AuthBrowserContext" AS c
            ON c.id = o."contextId"
          CROSS JOIN boundary
          WHERE o.id = ${candidate.id}::uuid
            AND o."contextId" = ${candidate.contextId}::uuid
        `;

      if (!Array.isArray(snapshots) || snapshots.length !== 1) {
        return 'CHANGED';
      }

      const snapshot = snapshots[0];
      const nowMs = epochMillis(snapshot?.nowMs);
      const evidence = snapshot
        ? {
            ...snapshot,
            createdAtMs: requiredEpochMillis(snapshot.createdAtMs),
            expiresAtMs: requiredEpochMillis(snapshot.expiresAtMs),
            processingDeadlineAtMs: optionalEpochMillis(
              snapshot.processingDeadlineAtMs,
            ),
            credentialConfirmedAtMs: optionalEpochMillis(
              snapshot.credentialConfirmedAtMs,
            ),
            accountCommittedAtMs: optionalEpochMillis(
              snapshot.accountCommittedAtMs,
            ),
            committedAtMs: optionalEpochMillis(snapshot.committedAtMs),
            acknowledgedAtMs: optionalEpochMillis(snapshot.acknowledgedAtMs),
            resolvedAtMs: optionalEpochMillis(snapshot.resolvedAtMs),
          }
        : null;

      if (
        !snapshot ||
        !evidence ||
        nowMs === null ||
        !isAuthOperationRetentionEligible(evidence, nowMs)
      ) {
        return 'CHANGED';
      }

      const deleted = await tx.$queryRaw<Array<{ id: string }>>`
          DELETE FROM "AuthOperation" AS o
          WHERE o.id = ${candidate.id}::uuid
            AND o."contextId" = ${candidate.contextId}::uuid
            AND ${NO_PROTECTED_REFERENCES}
          RETURNING o.id
        `;

      if (deleted.length === 0) {
        return 'CHANGED';
      }

      if (deleted.length !== 1 || deleted[0]?.id !== candidate.id) {
        throw retentionUnavailable();
      }

      return 'DELETED';
    }, TRANSACTION_OPTIONS);
  }
}

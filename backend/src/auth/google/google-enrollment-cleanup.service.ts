import { Injectable } from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

export const GOOGLE_ENROLLMENT_CLEANUP_POLICY =
  Object.freeze({
    maximumBatchSize: 500,
    intervalMs: 300_000,
  });

export type GoogleEnrollmentCleanupResult = Readonly<{
  deletedEnrollments: number;
}>;

function unavailable(): Error {
  return new Error(
    'Google enrollment cleanup unavailable.',
  );
}

/**
 * Bounded maintenance of expired Google enrollments.
 *
 * Both consumed and unused legacy enrollments become
 * eligible only after expiration. Locked rows are skipped.
 * Operation-bound records are retained for coordinated
 * recovery and dedicated operation-aware maintenance.
 *
 * No account, session or authentication-token records
 * are modified by this service.
 */
@Injectable()
export class GoogleEnrollmentCleanupService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async cleanupExpiredEnrollments(
    signal?: AbortSignal,
  ): Promise<GoogleEnrollmentCleanupResult> {
    if (signal?.aborted) {
      return Object.freeze({
        deletedEnrollments: 0,
      });
    }

    try {
      const deleted = await this.prisma.$transaction(
        async (tx) => {
          if (signal?.aborted) {
            return 0;
          }

          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          if (signal?.aborted) {
            return 0;
          }

          const count = await tx.$executeRaw`
            WITH cleanup_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            ),
            expired AS MATERIALIZED (
              SELECT enrollment."id"
              FROM "AuthGoogleEnrollment" AS enrollment
              CROSS JOIN cleanup_time
              WHERE enrollment."expiresAt" <= cleanup_time."now"
              AND enrollment."operationId" IS NULL
              ORDER BY enrollment."expiresAt" ASC,
                       enrollment."id" ASC
              LIMIT ${GOOGLE_ENROLLMENT_CLEANUP_POLICY.maximumBatchSize}
              FOR UPDATE OF enrollment SKIP LOCKED
            )
            DELETE FROM "AuthGoogleEnrollment" AS enrollment
            USING expired, cleanup_time
            WHERE enrollment."id" = expired."id"
              AND enrollment."expiresAt" <= cleanup_time."now"
              AND enrollment."operationId" IS NULL
          `;

          if (
            !Number.isSafeInteger(count) ||
            count < 0 ||
            count >
              GOOGLE_ENROLLMENT_CLEANUP_POLICY.maximumBatchSize
          ) {
            throw unavailable();
          }

          return count;
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      if (
        !Number.isSafeInteger(deleted) ||
        deleted < 0 ||
        deleted >
          GOOGLE_ENROLLMENT_CLEANUP_POLICY.maximumBatchSize
      ) {
        throw unavailable();
      }

      return Object.freeze({
        deletedEnrollments: deleted,
      });
    } catch {
      // Never expose raw database errors or enrollment data.
      throw unavailable();
    }
  }
}

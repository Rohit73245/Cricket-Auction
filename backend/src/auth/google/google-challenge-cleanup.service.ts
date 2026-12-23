import { Injectable } from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

export const GOOGLE_CHALLENGE_CLEANUP_POLICY =
  Object.freeze({
    maximumBatchSize: 500,
    intervalMs: 300_000,
  });

export type GoogleChallengeCleanupResult = Readonly<{
  deletedChallenges: number;
}>;

function unavailable(): Error {
  return new Error(
    'Google challenge cleanup unavailable.',
  );
}

/**
 * Bounded maintenance of expired Google challenges.
 *
 * Both consumed and unused legacy challenges become
 * eligible only after expiration. Locked rows are skipped.
 * Operation-bound records are retained for coordinated
 * recovery and dedicated operation-aware maintenance.
 *
 * No account, session or authentication-token records
 * are modified by this service.
 */
@Injectable()
export class GoogleChallengeCleanupService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async cleanupExpiredChallenges(
    signal?: AbortSignal,
  ): Promise<GoogleChallengeCleanupResult> {
    if (signal?.aborted) {
      return Object.freeze({
        deletedChallenges: 0,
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
              SELECT challenge."id"
              FROM "AuthGoogleChallenge" AS challenge
              CROSS JOIN cleanup_time
              WHERE challenge."expiresAt" <= cleanup_time."now"
              AND challenge."operationId" IS NULL
              ORDER BY challenge."expiresAt" ASC,
                       challenge."id" ASC
              LIMIT ${GOOGLE_CHALLENGE_CLEANUP_POLICY.maximumBatchSize}
              FOR UPDATE OF challenge SKIP LOCKED
            )
            DELETE FROM "AuthGoogleChallenge" AS challenge
            USING expired, cleanup_time
            WHERE challenge."id" = expired."id"
              AND challenge."expiresAt" <= cleanup_time."now"
              AND challenge."operationId" IS NULL
          `;

          if (
            !Number.isSafeInteger(count) ||
            count < 0 ||
            count >
              GOOGLE_CHALLENGE_CLEANUP_POLICY.maximumBatchSize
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
          GOOGLE_CHALLENGE_CLEANUP_POLICY.maximumBatchSize
      ) {
        throw unavailable();
      }

      return Object.freeze({
        deletedChallenges: deleted,
      });
    } catch {
      // Never expose raw database errors or challenge data.
      throw unavailable();
    }
  }
}

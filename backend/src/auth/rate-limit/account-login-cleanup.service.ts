import {
  Injectable,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  ACCOUNT_LOGIN_RATE_LIMIT,
  isAccountLoginThrottleKey,
} from './account-login-rate-limit.policy.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  configureAccountLoginTransaction,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

export const ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE =
  ACCOUNT_LOGIN_RATE_LIMIT.cleanupMaximumBatchSize;

// Keep discovery aligned with the canonical account UUID policy.
// Application-level candidate validation remains authoritative.
const ACCOUNT_LOGIN_CLEANUP_KEY_PATTERN =
  '^account:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

export type AccountLoginCleanupResult = Readonly<{
  discoveredCandidates: number;
  processedAccounts: number;
  skippedAccounts: number;
  failedAccounts: number;
  deletedAttempts: number;
}>;

type CleanupCandidate = Readonly<{
  id: string;
  throttleKey: string;
}>;

type AccountCleanupResult = Readonly<{
  skipped: boolean;
  deletedAttempts: number;
}>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function cleanupUnavailable(): Error {
  return new Error('Account login cleanup unavailable.');
}

/**
 * Background maintenance for expired account login attempts.
 *
 * Discovery is bounded and does not authorize deletion.
 * Every deletion must acquire the same throttle parent lock
 * used by authentication mutations and recheck expiry.
 *
 * Throttle parents and their sequences are never modified.
 */
@Injectable()
export class AccountLoginCleanupService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async cleanupExpiredAttempts(
    signal?: AbortSignal,
  ): Promise<AccountLoginCleanupResult> {
    if (signal?.aborted) {
      return Object.freeze({
        discoveredCandidates: 0,
        processedAccounts: 0,
        skippedAccounts: 0,
        failedAccounts: 0,
        deletedAttempts: 0,
      });
    }

    let candidates: CleanupCandidate[];

    try {
      candidates = await this.discoverCandidates();
    } catch {
      throw cleanupUnavailable();
    }

    // Discovery is allowed to settle, but shutdown must
    // prevent any new account transactions.
    if (signal?.aborted) {
      return Object.freeze({
        discoveredCandidates: candidates.length,
        processedAccounts: 0,
        skippedAccounts: 0,
        failedAccounts: 0,
        deletedAttempts: 0,
      });
    }

    const grouped = new Map<string, string[]>();

    for (const candidate of candidates) {
      const ids = grouped.get(candidate.throttleKey);

      if (ids) {
        ids.push(candidate.id);
      } else {
        grouped.set(
          candidate.throttleKey,
          [candidate.id],
        );
      }
    }

    let processedAccounts = 0;
    let skippedAccounts = 0;
    let failedAccounts = 0;
    let deletedAttempts = 0;

    // Process accounts sequentially. Never hold more than
    // one throttle parent lock in a cleanup transaction.
    for (const [key, ids] of grouped) {
      // Do not interrupt an active transaction. Observe
      // cancellation only before starting the next account.
      if (signal?.aborted) {
        break;
      }

      try {
        const result = await this.cleanupAccount(
          key,
          ids,
        );

        if (result.skipped) {
          skippedAccounts += 1;
        } else {
          processedAccounts += 1;
          deletedAttempts += result.deletedAttempts;
        }
      } catch {
        // One account failure must not roll back previously
        // committed accounts or prevent later accounts.
        // Never return raw database diagnostics.
        failedAccounts += 1;
      }
    }

    return Object.freeze({
      discoveredCandidates: candidates.length,
      processedAccounts,
      skippedAccounts,
      failedAccounts,
      deletedAttempts,
    });
  }

  private async discoverCandidates():
    Promise<CleanupCandidate[]> {
    return this.prisma.$transaction(
      async (tx) => {
        await configureAccountLoginTransaction(tx);

        // Discovery time is advisory. Authoritative deletion
        // time is obtained again after the parent lock.
        const now = await readAccountLoginDatabaseTime(tx);

        // Filter supported canonical account keys before
        // applying the batch limit. Unsupported namespaces
        // must never starve valid account cleanup.
        const rows = await tx.$queryRaw<CleanupCandidate[]>`
          SELECT "id", "throttleKey"
          FROM "AuthLoginAttempt"
          WHERE "expiresAt" <= ${now}
            AND length("throttleKey") = 44
            AND "throttleKey" COLLATE "C" ~ ${ACCOUNT_LOGIN_CLEANUP_KEY_PATTERN}
          ORDER BY "expiresAt" ASC, "id" ASC
          LIMIT ${ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE}
        `;

        if (
          !Array.isArray(rows)
          || rows.length > ACCOUNT_LOGIN_CLEANUP_BATCH_SIZE
        ) {
          throw cleanupUnavailable();
        }

        const seen = new Set<string>();
        const result: CleanupCandidate[] = [];

        for (const row of rows) {
          if (
            !row
            || typeof row.id !== 'string'
            || !UUID_PATTERN.test(row.id)
            || !isAccountLoginThrottleKey(row.throttleKey)
            || seen.has(row.id)
          ) {
            throw cleanupUnavailable();
          }

          seen.add(row.id);

          result.push(Object.freeze({
            id: row.id,
            throttleKey: row.throttleKey,
          }));
        }

        return result;
      },
      ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
    );
  }

  private async cleanupAccount(
    key: string,
    ids: string[],
  ): Promise<AccountCleanupResult> {
    return this.prisma.$transaction(
      async (tx) => {
        await configureAccountLoginTransaction(tx);

        // Use the existing parent lock hierarchy without
        // waiting behind an active authentication operation.
        const locked = await tx.$queryRaw<
          Array<{ key: string }>
        >`
          SELECT "key"
          FROM "AuthLoginThrottle"
          WHERE "key" = ${key}
          FOR UPDATE SKIP LOCKED
        `;

        if (!Array.isArray(locked)) {
          throw cleanupUnavailable();
        }

        // A missing or busy parent is safe to skip.
        if (locked.length === 0) {
          return {
            skipped: true,
            deletedAttempts: 0,
          };
        }

        if (
          locked.length !== 1
          || locked[0]?.key !== key
        ) {
          throw cleanupUnavailable();
        }

        // A reservation may have become a recorded failure
        // since discovery. Recheck its current expiry.
        const now = await readAccountLoginDatabaseTime(tx);

        const deleted = await tx.authLoginAttempt.deleteMany({
          where: {
            throttleKey: key,
            id: {
              in: ids,
            },
            expiresAt: {
              lte: now,
            },
          },
        });

        if (
          !Number.isSafeInteger(deleted.count)
          || deleted.count < 0
          || deleted.count > ids.length
        ) {
          throw cleanupUnavailable();
        }

        return {
          skipped: false,
          deletedAttempts: deleted.count,
        };
      },
      ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
    );
  }
}

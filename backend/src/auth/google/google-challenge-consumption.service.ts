import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

export type ConsumedGoogleChallenge = Readonly<{
  consumed: true;
}>;

function invalidChallenge(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google authentication challenge.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

/**
 * Atomically consumes a browser-bound Google challenge.
 *
 * The caller must first verify the Google ID token signature
 * and claims, including its matching nonce.
 *
 * This service does not authenticate accounts or issue
 * sessions. A consumed challenge must never be restored,
 * even if subsequent authentication operations fail.
 */
@Injectable()
export class GoogleChallengeConsumptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async consume(
    nonce: unknown,
    browserBinding: unknown,
  ): Promise<ConsumedGoogleChallenge> {
    if (
      !isValidGoogleNonce(nonce) ||
      !isValidGoogleNonce(browserBinding)
    ) {
      throw invalidChallenge();
    }

    let consumed: boolean;

    try {
      const nonceHash = this.secrets.hashNonce(nonce);

      const browserBindingHash =
        this.secrets.hashBrowserBinding(browserBinding);

      consumed = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const rows = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT "id"
            FROM "AuthGoogleChallenge"
            WHERE "nonceHash" = ${nonceHash}
              AND "browserBindingHash" = ${browserBindingHash}
              AND "consumedAt" IS NULL
              AND "operationId" IS NULL
              AND "cookieSlot" IS NULL
            FOR UPDATE
          `;

          if (rows.length === 0) {
            return false;
          }

          if (rows.length !== 1) {
            throw unavailable();
          }

          // Obtain the current database time only after
          // acquiring the challenge row lock.
          const updated = await tx.$executeRaw`
            WITH challenge_time AS MATERIALIZED (
              SELECT
                date_trunc(
                  'milliseconds',
                  clock_timestamp() AT TIME ZONE 'UTC'
                ) AS "now"
            )
            UPDATE "AuthGoogleChallenge" AS challenge
            SET "consumedAt" = challenge_time."now"
            FROM challenge_time
            WHERE challenge."id" = ${rows[0].id}::uuid
              AND challenge."nonceHash" = ${nonceHash}
              AND challenge."browserBindingHash" = ${browserBindingHash}
              AND challenge."consumedAt" IS NULL
              AND challenge."operationId" IS NULL
              AND challenge."cookieSlot" IS NULL
              AND challenge."createdAt" <= challenge_time."now"
              AND challenge."expiresAt" > challenge_time."now"
          `;

          if (updated === 0) {
            return false;
          }

          if (updated !== 1) {
            throw unavailable();
          }

          return true;
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch {
      // Do not expose database errors, hashes or secrets.
      throw unavailable();
    }

    if (consumed === false) {
      throw invalidChallenge();
    }

    if (consumed !== true) {
      throw unavailable();
    }

    return Object.freeze({
      consumed: true,
    });
  }
}

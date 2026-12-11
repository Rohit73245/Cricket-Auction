import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  GOOGLE_CHALLENGE_SECRET_POLICY,
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  createGoogleChallengeTiming,
  googleChallengeCookieMaxAge,
  type GoogleChallengeTiming,
} from './google-challenge-timing.policy.js';

export type IssuedGoogleChallenge = Readonly<{
  nonce: string;
  browserBinding: string;
  expiresAt: string;
  timing: GoogleChallengeTiming;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}


async function readDatabaseTime(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const rows = await tx.$queryRaw<
    Array<{ epochMs: bigint }>
  >`
    SELECT floor(
      extract(epoch FROM clock_timestamp()) * 1000
    )::bigint AS "epochMs"
  `;

  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    typeof rows[0]?.epochMs !== 'bigint'
  ) {
    throw unavailable();
  }

  const milliseconds = Number(rows[0].epochMs);

  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds <= 0
  ) {
    throw unavailable();
  }

  const result = new Date(milliseconds);

  if (result.getTime() !== milliseconds) {
    throw unavailable();
  }

  return result;
}

/**
 * Persists a short-lived Google authentication challenge.
 *
 * Only hashes are stored in PostgreSQL.
 * Raw secrets are returned internally after persistence.
 *
 * The caller must enforce configuration, request rate limits,
 * trusted origin and protected browser-binding cookie delivery.
 *
 * This service does not authenticate accounts or consume
 * challenges.
 */
@Injectable()
export class GoogleChallengeIssuanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async issue(): Promise<IssuedGoogleChallenge> {
    try {
      const generated = this.secrets.generate();

      const persisted = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const createdAt = await readDatabaseTime(tx);

          const expiry = new Date(
            createdAt.getTime() +
              GOOGLE_CHALLENGE_SECRET_POLICY.ttlSeconds * 1000,
          );

          if (!Number.isFinite(expiry.getTime())) {
            throw unavailable();
          }

          await tx.authGoogleChallenge.create({
            data: {
              nonceHash: generated.nonceHash,
              browserBindingHash:
                generated.browserBindingHash,
              createdAt,
              expiresAt: expiry,
            },
            select: {
              id: true,
            },
          });

          // Recheck authoritative time after persistence.
          // Reject expired or backward-clock results before commit.
          const observedAtMs = performance.now();
          const confirmedAt = await readDatabaseTime(tx);

          if (
            confirmedAt.getTime() < createdAt.getTime() ||
            confirmedAt.getTime() >= expiry.getTime()
          ) {
            throw unavailable();
          }

          const timing = createGoogleChallengeTiming(
            expiry.getTime(),
            confirmedAt.getTime(),
            observedAtMs,
          );

          return { expiry, timing };
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      const { expiry: expiresAt, timing } = persisted;

      if (
        !(expiresAt instanceof Date) ||
        !Number.isFinite(expiresAt.getTime())
      ) {
        throw unavailable();
      }

      // Include transaction completion and response latency.
      // Never return a challenge with an unusable lifetime.
      googleChallengeCookieMaxAge(timing);

      return Object.freeze({
        nonce: generated.nonce,
        browserBinding: generated.browserBinding,
        expiresAt: expiresAt.toISOString(),
        timing,
      });
    } catch {
      // Database and cryptographic errors may contain
      // internal details. Never expose or log them here.
      throw unavailable();
    }
  }
}

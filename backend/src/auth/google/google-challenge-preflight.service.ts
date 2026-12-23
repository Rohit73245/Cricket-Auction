import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

export interface GoogleChallengePreflightResult {
  readonly valid: true;
}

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
 * Read-only validation before external credential verification.
 *
 * A successful preflight is not authentication and does not
 * reserve or consume the challenge. The caller must verify
 * Google's credential and atomically consume the challenge
 * before resolving an account or creating a session.
 */
@Injectable()
export class GoogleChallengePreflightService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async validate(
    nonce: unknown,
    browserBinding: unknown,
  ): Promise<Readonly<GoogleChallengePreflightResult>> {
    if (
      !isValidGoogleNonce(nonce) ||
      !isValidGoogleNonce(browserBinding)
    ) {
      throw invalidChallenge();
    }

    let valid: boolean;

    try {
      const nonceHash = this.secrets.hashNonce(nonce);

      const browserBindingHash =
        this.secrets.hashBrowserBinding(browserBinding);

      valid = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          await tx.$executeRaw`
            SET LOCAL statement_timeout = '5s'
          `;

          const rows = await tx.$queryRaw<
            Array<{ valid: boolean }>
          >`
            WITH validation_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            SELECT EXISTS (
              SELECT 1
              FROM "AuthGoogleChallenge" AS challenge
              CROSS JOIN validation_time
              WHERE challenge."nonceHash" = ${nonceHash}
                AND challenge."browserBindingHash" =
                  ${browserBindingHash}
                AND challenge."consumedAt" IS NULL
                AND challenge."operationId" IS NULL
                AND challenge."cookieSlot" IS NULL
                AND challenge."createdAt" <=
                  validation_time."now"
                AND challenge."expiresAt" >
                  validation_time."now"
            ) AS "valid"
          `;

          if (
            !Array.isArray(rows) ||
            rows.length !== 1 ||
            typeof rows[0]?.valid !== 'boolean'
          ) {
            throw unavailable();
          }

          return rows[0].valid;
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      if (typeof valid !== 'boolean') {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }

    if (!valid) {
      throw invalidChallenge();
    }

    return Object.freeze({
      valid: true as const,
    });
  }
}

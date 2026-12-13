import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  isValidGoogleNonce,
  isValidGoogleSubject,
} from './google-credential.policy.js';

import type {
  VerifiedGoogleIdentity,
} from './google-credential.policy.js';

import {
  normalizeEmail,
  normalizeFullName,
} from '../validation/account-validation.policy.js';

import {
  GOOGLE_ENROLLMENT_SECRET_POLICY,
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  createGoogleChallengeTiming,
  googleChallengeCookieMaxAge,
} from './google-challenge-timing.policy.js';

import type {
  GoogleChallengeTiming,
} from './google-challenge-timing.policy.js';

export type IssuedGoogleEnrollment = Readonly<{
  token: string;
  browserBinding: string;
  expiresAt: string;
  timing: GoogleChallengeTiming;
  fullName: string | null;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isSafeInteger(value.getTime()) &&
    value.getTime() > 0
  );
}

function validHash(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    !/[^0-9a-f]/.test(value)
  );
}

/**
 * Internal enrollment issuance only.
 *
 * The caller must have verified the Google credential,
 * consumed the browser-bound Google challenge and
 * resolved the identity as requiring registration.
 *
 * Identity resolution remains advisory. Account and
 * identity uniqueness must be enforced again during
 * transactional enrollment completion.
 *
 * Never expose this internal result directly over HTTP.
 */
@Injectable()
export class GoogleEnrollmentIssuanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleEnrollmentSecretService,
  ) {}

  async issue(
    identity: VerifiedGoogleIdentity,
  ): Promise<IssuedGoogleEnrollment> {
    if (
      !identity ||
      typeof identity !== 'object' ||
      Array.isArray(identity) ||
      !isValidGoogleSubject(identity.subject)
    ) {
      throw new UnauthorizedException(
        'Invalid Google enrollment identity.',
      );
    }

    const subject = identity.subject;
    const email = normalizeEmail(identity.email);
    const emailOwnership = identity.emailOwnership;
    const fullName = identity.fullName;

    if (
      fullName !== null &&
      (
        typeof fullName !== 'string' ||
        normalizeFullName(fullName) !== fullName
      )
    ) {
      throw new UnauthorizedException(
        'Invalid Google enrollment identity.',
      );
    }

    if (
      email === null ||
      email !== identity.email ||
      (
        emailOwnership !== 'GOOGLE_AUTHORITATIVE' &&
        emailOwnership !== 'LOCAL_VERIFICATION_REQUIRED'
      )
    ) {
      throw new UnauthorizedException(
        'Invalid Google enrollment identity.',
      );
    }

    try {
      const generated = this.secrets.generate();

      const {
        token,
        tokenHash,
        browserBinding,
        browserBindingHash,
      } = generated;

      if (
        !isValidGoogleNonce(token) ||
        !isValidGoogleNonce(browserBinding) ||
        token === browserBinding ||
        !validHash(tokenHash) ||
        !validHash(browserBindingHash) ||
        tokenHash === browserBindingHash ||
        this.secrets.hashToken(token) !== tokenHash ||
        this.secrets.hashBrowserBinding(browserBinding) !==
          browserBindingHash
      ) {
        throw unavailable();
      }

      const result = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          await tx.$executeRaw`
            SET LOCAL statement_timeout = '5s'
          `;

          const clocks = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT
              (clock_timestamp() AT TIME ZONE 'UTC')
                ::timestamp(3) AS "now"
          `;

          if (
            clocks.length !== 1 ||
            !validDate(clocks[0]?.now)
          ) {
            throw unavailable();
          }

          const createdAt = clocks[0].now;

          const expiresAt = new Date(
            createdAt.getTime() +
              GOOGLE_ENROLLMENT_SECRET_POLICY.ttlSeconds *
                1000,
          );

          if (!validDate(expiresAt)) {
            throw unavailable();
          }

          const stored =
            await tx.authGoogleEnrollment.create({
              data: {
                tokenHash,
                browserBindingHash,
                subject,
                email,
                emailOwnership,
                fullName,
                createdAt,
                expiresAt,
                consumedAt: null,
              },
              select: {
                createdAt: true,
                expiresAt: true,
              },
            });

          if (
            !validDate(stored?.createdAt) ||
            !validDate(stored?.expiresAt) ||
            stored.createdAt.getTime() !==
              createdAt.getTime() ||
            stored.expiresAt.getTime() !==
              expiresAt.getTime()
          ) {
            throw unavailable();
          }

          const observedAtMs = performance.now();

          const confirmed = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT
              (clock_timestamp() AT TIME ZONE 'UTC')
                ::timestamp(3) AS "now"
          `;

          if (
            confirmed.length !== 1 ||
            !validDate(confirmed[0]?.now) ||
            confirmed[0].now.getTime() <
              createdAt.getTime() ||
            confirmed[0].now.getTime() >=
              expiresAt.getTime()
          ) {
            throw unavailable();
          }

          const timing = createGoogleChallengeTiming(
            expiresAt.getTime(),
            confirmed[0].now.getTime(),
            observedAtMs,
          );

          return { expiresAt, timing };
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      if (!validDate(result?.expiresAt)) {
        throw unavailable();
      }

      googleChallengeCookieMaxAge(result.timing);

      return Object.freeze({
        fullName,
        token,
        browserBinding,
        expiresAt: result.expiresAt.toISOString(),
        timing: result.timing,
      });
    } catch {
      throw unavailable();
    }
  }
}

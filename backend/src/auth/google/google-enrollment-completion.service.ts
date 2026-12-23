import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  normalizeEmail,
  normalizeFullName,
  normalizeUsername,
  isValidUsername,
} from '../validation/account-validation.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  OWN_ACCOUNT_SELECT,
  toOwnAccountResponse,
  type OwnAccountResponse,
} from '../account/account-selection.policy.js';

import {
  isValidGoogleNonce,
  isValidGoogleSubject,
} from './google-credential.policy.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

type EnrollmentRecord = {
  id: string;
  subject: string;
  email: string;
  emailOwnership:
    | 'GOOGLE_AUTHORITATIVE'
    | 'LOCAL_VERIFICATION_REQUIRED';
  fullName: string | null;
  createdAt: Date;
  expiresAt: Date;
};

/**
 * Sensitive internal enrollment result.
 * Never serialize this result directly into an HTTP response.
 * The Google subject originates exclusively from the committed
 * server-side enrollment record.
 */
export type CompletedGoogleEnrollment = Readonly<{
  account: OwnAccountResponse;
  verifiedGoogleSubject: string;
}>;

type CompletionResult =
  | Readonly<{ status: 'INVALID_ENROLLMENT' }>
  | Readonly<{
      status: 'COMPLETED';
      account: OwnAccountResponse;
      verifiedGoogleSubject: string;
    }>;

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

function invalidEnrollment(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google enrollment.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Unable to create account with the supplied details.',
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
    /^[0-9a-f]{64}$/.test(value)
  );
}

function validEnrollmentRecord(
  row: EnrollmentRecord,
): boolean {
  return (
    !!row &&
    isValidUserId(row.id) &&
    isValidGoogleSubject(row.subject) &&
    typeof row.email === 'string' &&
    normalizeEmail(row.email) === row.email &&
    (
      row.emailOwnership === 'GOOGLE_AUTHORITATIVE' ||
      row.emailOwnership === 'LOCAL_VERIFICATION_REQUIRED'
    ) &&
    (
      row.fullName === null ||
      (
        typeof row.fullName === 'string' &&
        normalizeFullName(row.fullName) === row.fullName
      )
    ) &&
    validDate(row.createdAt) &&
    validDate(row.expiresAt) &&
    row.expiresAt.getTime() > row.createdAt.getTime() &&
    row.expiresAt.getTime() - row.createdAt.getTime()
      <= 300000
  );
}

class InvalidEnrollmentFallbackName extends Error {}

class EnrollmentExpiredDuringCompletion extends Error {}

/**
 * Completes a previously verified, browser-bound Google
 * enrollment.
 *
 * Identity metadata is obtained exclusively from the
 * server-side enrollment record.
 *
 * Account creation, identity creation and consumption
 * must commit together or roll back together.
 *
 * This service does not issue sessions, send email,
 * link existing accounts or grant auction permissions.
 */
@Injectable()
export class GoogleEnrollmentCompletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleEnrollmentSecretService,
  ) {}

  /**
   * Preserves the existing account-only response contract.
   */
  async complete(
    token: unknown,
    browserBinding: unknown,
    rawFullName: unknown,
    username: unknown,
  ): Promise<OwnAccountResponse> {
    const completed = await this.completeForAuthentication(
      token,
      browserBinding,
      rawFullName,
      username,
    );

    return completed.account;
  }

  /**
   * Internal authentication workflow entry point.
   * Returns trusted identity metadata only after account,
   * identity and enrollment consumption have committed.
   */
  async completeForAuthentication(
    token: unknown,
    browserBinding: unknown,
    rawFullName: unknown,
    username: unknown,
  ): Promise<CompletedGoogleEnrollment> {
    if (
      !isValidGoogleNonce(token) ||
      !isValidGoogleNonce(browserBinding) ||
      token === browserBinding
    ) {
      throw invalidEnrollment();
    }

    const usernameNormalized = normalizeUsername(username);

    if (
      usernameNormalized === null ||
      !isValidUsername(username)
    ) {
      throw invalidRequest();
    }

    let result: CompletionResult;

    try {
      const tokenHash = this.secrets.hashToken(token);

      const browserBindingHash =
        this.secrets.hashBrowserBinding(browserBinding);

      if (
        !validHash(tokenHash) ||
        !validHash(browserBindingHash) ||
        tokenHash === browserBindingHash
      ) {
        throw unavailable();
      }

      result = await this.prisma.$transaction(
        async (tx): Promise<CompletionResult> => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          await tx.$executeRaw`
            SET LOCAL statement_timeout = '5s'
          `;

          const rows = await tx.$queryRaw<
            EnrollmentRecord[]
          >`
            SELECT
              "id",
              "subject",
              "email",
              "emailOwnership"::text AS "emailOwnership",
              "fullName",
              "createdAt",
              "expiresAt"
            FROM "AuthGoogleEnrollment"
            WHERE "tokenHash" = ${tokenHash}
              AND "browserBindingHash" = ${browserBindingHash}
              AND "consumedAt" IS NULL
              AND "operationId" IS NULL
            FOR UPDATE
          `;

          if (!Array.isArray(rows)) {
            throw unavailable();
          }

          if (rows.length === 0) {
            return Object.freeze({
              status: 'INVALID_ENROLLMENT',
            });
          }

          if (
            rows.length !== 1 ||
            !validEnrollmentRecord(rows[0])
          ) {
            throw unavailable();
          }

          const enrollment = rows[0];

          // Check expiry only after obtaining the row lock.
          const clock = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS "now"
          `;

          if (
            !Array.isArray(clock) ||
            clock.length !== 1 ||
            !validDate(clock[0]?.now)
          ) {
            throw unavailable();
          }

          const now = clock[0].now;

          if (
            now.getTime() < enrollment.createdAt.getTime() ||
            now.getTime() >= enrollment.expiresAt.getTime()
          ) {
            return Object.freeze({
              status: 'INVALID_ENROLLMENT',
            });
          }

          // Prefer the verified server-side Google name.
          // Client input is used only when no verified name exists.
          const fullName =
            enrollment.fullName ??
            normalizeFullName(rawFullName);

          if (fullName === null) {
            throw new InvalidEnrollmentFallbackName();
          }

          const emailVerifiedAt =
            enrollment.emailOwnership ===
              'GOOGLE_AUTHORITATIVE'
              ? now
              : null;

          // Database uniqueness constraints remain the
          // final authority for email, username and subject.
          const account = await tx.user.create({
            data: {
              fullName,
              username,
              usernameNormalized,
              email: enrollment.email,
              passwordHash: null,
              emailVerifiedAt,
            },
            select: OWN_ACCOUNT_SELECT,
          });

          if (
            !account ||
            !isValidUserId(account.id) ||
            account.fullName !== fullName ||
            account.username !== username ||
            account.email !== enrollment.email ||
            !validDate(account.createdAt) ||
            !validDate(account.updatedAt) ||
            (
              emailVerifiedAt === null
                ? account.emailVerifiedAt !== null
                : (
                    !validDate(account.emailVerifiedAt) ||
                    account.emailVerifiedAt.getTime() !==
                      emailVerifiedAt.getTime()
                  )
            )
          ) {
            throw unavailable();
          }

          const identity = await tx.authIdentity.create({
            data: {
              userId: account.id,
              provider: 'GOOGLE',
              providerUserId: enrollment.subject,
            },
            select: {
              id: true,
              userId: true,
              provider: true,
              providerUserId: true,
            },
          });

          if (
            !identity ||
            !isValidUserId(identity.id) ||
            identity.userId !== account.id ||
            identity.provider !== 'GOOGLE' ||
            identity.providerUserId !== enrollment.subject
          ) {
            throw unavailable();
          }

          // Recheck authoritative time after account and
          // identity creation, including uniqueness waits.
          const updated = await tx.$executeRaw`
            WITH enrollment_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            UPDATE "AuthGoogleEnrollment" AS enrollment
            SET "consumedAt" = enrollment_time."now"
            FROM enrollment_time
            WHERE enrollment."id" = ${enrollment.id}::uuid
              AND enrollment."tokenHash" = ${tokenHash}
              AND enrollment."browserBindingHash" =
                ${browserBindingHash}
              AND enrollment."consumedAt" IS NULL
              AND enrollment."operationId" IS NULL
              AND enrollment."createdAt" <=
                enrollment_time."now"
              AND enrollment."expiresAt" >
                enrollment_time."now"
              AND enrollment_time."now" >= ${now}::timestamp
          `;

          if (updated === 0) {
            // Throw rather than return so the account and
            // identity inserts are rolled back.
            throw new EnrollmentExpiredDuringCompletion();
          }

          if (updated !== 1) {
            throw unavailable();
          }

          return Object.freeze({
            status: 'COMPLETED',
            account: toOwnAccountResponse(account),
            verifiedGoogleSubject: enrollment.subject,
          });
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch (error) {
      if (error instanceof InvalidEnrollmentFallbackName) {
        throw invalidRequest();
      }

      if (
        error instanceof EnrollmentExpiredDuringCompletion
      ) {
        throw invalidEnrollment();
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw conflict();
      }

      // Never expose database errors, secrets, identity
      // metadata or uniqueness constraint names.
      throw unavailable();
    }

    if (result?.status === 'INVALID_ENROLLMENT') {
      throw invalidEnrollment();
    }

    if (
      result?.status !== 'COMPLETED' ||
      !result.account ||
      !isValidUserId(result.account.id) ||
      !isValidGoogleSubject(result.verifiedGoogleSubject)
    ) {
      throw unavailable();
    }

    return Object.freeze({
      account: result.account,
      verifiedGoogleSubject: result.verifiedGoogleSubject,
    });
  }
}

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

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  beginLockedOperation,
  validateFenceProof,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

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
export type CompletedCoordinatedGoogleEnrollment = Readonly<{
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
export class CoordinatedGoogleEnrollmentCompletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleEnrollmentSecretService,
  ) {}

  /**
   * Internal authentication workflow entry point.
   * Returns trusted identity metadata only after account,
   * identity and enrollment consumption have committed.
   */
  async complete(
    token: unknown,
    browserBinding: unknown,
    rawFullName: unknown,
    username: unknown,
    enrollmentCookieSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<CompletedCoordinatedGoogleEnrollment> {
    const credentials = new BrowserContextCredentialService();

    if (
      !proof ||
      proof.expectedKind !== 'GOOGLE_ENROLLMENT' ||
      !credentials.isValidCookieSlot(enrollmentCookieSlot)
    ) {
      throw invalidEnrollment();
    }

    validateFenceProof(proof, credentials);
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

          const fence = await beginLockedOperation(
            tx,
            credentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'GOOGLE_ENROLLMENT') {
            throw invalidEnrollment();
          }

          const rows = await tx.$queryRaw<
            EnrollmentRecord[]
          >`
            SELECT
              enrollment."id",
              enrollment."subject",
              enrollment."email",
              enrollment."emailOwnership"::text AS "emailOwnership",
              enrollment."fullName",
              enrollment."createdAt",
              enrollment."expiresAt"
            FROM "AuthGoogleEnrollment" enrollment
            JOIN "AuthOperation" successor
              ON successor."id" = enrollment."operationId"
            JOIN "AuthOperation" predecessor
              ON predecessor."successorOperationId" = successor."id"
            JOIN "AuthGoogleChallenge" challenge
              ON challenge."consumptionOperationId" = predecessor."id"
            WHERE enrollment."tokenHash" = ${tokenHash}
              AND enrollment."browserBindingHash" = ${browserBindingHash}
              AND enrollment."cookieSlot" = ${enrollmentCookieSlot}
              AND enrollment."consumedAt" IS NULL
              AND successor."id" = ${fence.operationId}::uuid
              AND successor."contextId" = ${fence.contextId}::uuid
              AND successor."kind" = 'GOOGLE_ENROLLMENT'
              AND successor."status" = 'PROCESSING'
              AND successor."expectedContextRevision" = ${fence.revision}
              AND successor."userId" IS NULL
              AND successor."sessionId" IS NULL
              AND successor."accountCommittedAt" IS NULL
              AND successor."committedAt" IS NULL
              AND successor."resolvedAt" IS NULL
              AND predecessor."kind" = 'GOOGLE_LOGIN'
              AND predecessor."status" = 'HANDED_OFF'
              AND predecessor."contextId" = successor."contextId"
              AND predecessor."expectedContextRevision" =
                successor."expectedContextRevision"
              AND predecessor."resolvedAt" = successor."createdAt"
              AND enrollment."createdAt" = successor."createdAt"
              AND challenge."consumedAt" IS NOT NULL
              AND challenge."consumedAt" <= predecessor."resolvedAt"
              AND challenge."consumptionGoogleSubject" COLLATE "C" =
                enrollment."subject" COLLATE "C"
            FOR UPDATE OF enrollment, predecessor, challenge
          `;

          if (!Array.isArray(rows)) {
            throw unavailable();
          }

          if (rows.length === 0) {
            throw new EnrollmentExpiredDuringCompletion();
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
            throw new EnrollmentExpiredDuringCompletion();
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
          await revalidateMutationBoundary(tx, fence);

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
              AND enrollment."operationId" = ${fence.operationId}::uuid
              AND enrollment."cookieSlot" = ${enrollmentCookieSlot}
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

          await revalidateMutationBoundary(tx, fence);

          const committed = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            WITH commit_time AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS "now"
            )
            UPDATE "AuthOperation" AS operation
            SET
              "status" = 'ACCOUNT_COMMITTED',
              "userId" = ${account.id}::uuid,
              "accountCommittedAt" = commit_time."now",
              "updatedAt" = commit_time."now",
              "processingDeadlineAt" = NULL
            FROM commit_time,
                 "AuthBrowserContext" AS context,
                 "AuthGoogleEnrollment" AS enrollment
            WHERE operation."id" = ${fence.operationId}::uuid
              AND operation."contextId" = ${fence.contextId}::uuid
              AND operation."kind" = 'GOOGLE_ENROLLMENT'
              AND operation."status" = 'PROCESSING'
              AND operation."expectedContextRevision" = ${fence.revision}
              AND operation."processingDeadlineAt" =
                ${fence.processingDeadlineAt}
              AND operation."processingDeadlineAt" > commit_time."now"
              AND operation."expiresAt" > commit_time."now"
              AND operation."credentialConfirmedAt" IS NOT NULL
              AND operation."userId" IS NULL
              AND operation."sessionId" IS NULL
              AND operation."accountCommittedAt" IS NULL
              AND operation."committedAt" IS NULL
              AND operation."acknowledgedAt" IS NULL
              AND operation."resolvedAt" IS NULL
              AND context."id" = operation."contextId"
              AND context."status" = 'ACTIVE'
              AND context."revision" = ${fence.revision}
              AND context."expiresAt" > commit_time."now"
              AND enrollment."operationId" = operation."id"
              AND enrollment."id" = ${enrollment.id}::uuid
              AND enrollment."consumedAt" IS NOT NULL
              AND enrollment."consumedAt" <= commit_time."now"
              AND enrollment."expiresAt" > commit_time."now"
            RETURNING operation."id"
          `;

          if (
            committed.length !== 1 ||
            committed[0].id !== fence.operationId
          ) {
            throw new EnrollmentExpiredDuringCompletion();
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
      if (error instanceof UnauthorizedException) {
        throw invalidEnrollment();
      }

      if (error instanceof ConflictException) {
        throw conflict();
      }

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

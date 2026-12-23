import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { isValidUserId } from '../account/account-id.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  executeLockedCoordinatedRevocation,
  type LockedRevocationAuthorization,
} from './coordinated-revocation-transaction.policy.js';

import type { VerifiedRevocationIdentity } from './coordinated-revocation-binding.policy.js';

import type {
  RevocationContextEvidence,
  RevokedSessionEvidence,
} from './coordinated-revocation-transition.policy.js';

import { isCanonicalRefreshTokenHash } from './refresh-token.policy.js';

import { isRefreshCookieSlot } from './coordinated-refresh-binding.policy.js';

interface RevocationContextProof {
  readonly cookieSlot: string;
  readonly credential: string;
  readonly expectedRevision: bigint;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

function unavailable(): ConflictException {
  return new ConflictException('Authentication reconciliation unavailable.');
}

@Injectable()
export class CoordinatedRevocationService {
  private readonly credentials = new BrowserContextCredentialService();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Internal entry point only.
   *
   * Identity and authorization must be established
   * by trusted server-side authentication.
   * Never construct either from request-body fields.
   *
   * No HTTP activation or cookie mutation here.
   */
  async execute(
    identity: VerifiedRevocationIdentity,
    proof: RevocationContextProof,
    authorization: LockedRevocationAuthorization,
  ): Promise<Readonly<{ contextRevision: bigint }>> {
    if (
      !identity ||
      !isValidUserId(identity.userId) ||
      !isValidUserId(identity.sessionId) ||
      !proof ||
      !this.credentials.isValidCookieSlot(proof.cookieSlot) ||
      !this.credentials.isValidCredential(proof.credential) ||
      typeof proof.expectedRevision !== 'bigint' ||
      proof.expectedRevision < 0n ||
      proof.expectedRevision >= 9223372036854775807n ||
      !authorization ||
      (authorization.kind !== 'VERIFIED_ACCESS' &&
        authorization.kind !== 'RESTRICTED_ACCESS' &&
        authorization.kind !== 'VERIFIED_RECONCILIATION' &&
        authorization.kind !== 'RESTRICTED_REVOKED_RECONCILIATION')
    ) {
      throw unauthorized();
    }

    if (
      authorization.kind === 'RESTRICTED_REVOKED_RECONCILIATION' &&
      (
        proof.expectedRevision < 1n ||
        !isCanonicalRefreshTokenHash(authorization.refreshHash) ||
        !isRefreshCookieSlot(authorization.refreshCookieSlot)
      )
    ) {
      throw unauthorized();
    }

    const expected = Object.freeze({
      userId: identity.userId.toLowerCase(),
      sessionId: identity.sessionId.toLowerCase(),
    });

    const contextProof = Object.freeze({ ...proof });
    const verifiedAuthorization = Object.freeze({ ...authorization });

    try {
      return await this.prisma.$transaction(async (tx) => {
        await configureSessionTransaction(tx);

        const contexts = await tx.$queryRaw<
          Array<
            RevocationContextEvidence & {
              cookieSlot: string;
              credentialHash: string;
            }
          >
        >`
            SELECT
              id,
              "cookieSlot",
              "credentialHash",
              status,
              revision,
              "expiresAt"
            FROM "AuthBrowserContext"
            WHERE "cookieSlot" = ${contextProof.cookieSlot}
            FOR UPDATE
          `;

        const context = contexts[0];

        if (
          contexts.length !== 1 ||
          !context ||
          context.cookieSlot !== contextProof.cookieSlot ||
          !this.credentials.matchesCredential(
            contextProof.credential,
            context.credentialHash,
          )
        ) {
          throw unauthorized();
        }

        const retry =
          (
            verifiedAuthorization.kind === 'VERIFIED_RECONCILIATION' ||
            verifiedAuthorization.kind === 'RESTRICTED_REVOKED_RECONCILIATION'
          ) &&
          context.revision === contextProof.expectedRevision + 1n;

        if (
          context.status !== 'ACTIVE' ||
          (context.revision !== contextProof.expectedRevision && !retry)
        ) {
          throw unavailable();
        }

        // This non-operation wrapper must not bypass an
        // unresolved authentication operation.
        // Durable logout uses a separate fenced transaction.
        const clocks = await tx.$queryRaw<Array<{ now: Date }>>`
          SELECT date_trunc(
            'milliseconds',
            clock_timestamp() AT TIME ZONE 'UTC'
          ) AS now
        `;

        if (
          clocks.length !== 1 ||
          !(clocks[0]?.now instanceof Date) ||
          !Number.isFinite(clocks[0].now.getTime()) ||
          !(context.expiresAt instanceof Date) ||
          !Number.isFinite(context.expiresAt.getTime()) ||
          context.expiresAt <= clocks[0].now
        ) {
          throw unavailable();
        }

        const unresolved = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "AuthOperation"
          WHERE "contextId" = ${context.id}::uuid
            AND status IN (
              'PREPARED',
              'PROCESSING',
              'ACCOUNT_COMMITTED',
              'COMMITTED',
              'RECOVERY_REQUIRED'
            )
          ORDER BY id
          FOR UPDATE
        `;

        if (unresolved.length !== 0) {
          throw unavailable();
        }

        if (
          verifiedAuthorization.kind === 'RESTRICTED_REVOKED_RECONCILIATION'
        ) {
          const preparations = await tx.$queryRaw<Array<{ requestId: string }>>`
            SELECT p."requestId"
            FROM "AuthPreparationRequest" p
            LEFT JOIN "AuthOperation" o
              ON o.id = p."operationId"
            WHERE p."contextId" = ${context.id}::uuid
              AND p.status = 'PREPARED'
              AND (
                o.id IS NULL
                OR o."contextId" IS DISTINCT FROM p."contextId"
                OR o.status NOT IN (
                  'ACKNOWLEDGED',
                  'FAILED',
                  'CANCELLED',
                  'RECOVERED',
                  'HANDED_OFF'
                )
              )
          `;

          if (preparations.length !== 0) {
            throw unavailable();
          }
        }

        if (!(await lockSessionUser(tx, expected.userId))) {
          throw unauthorized();
        }

        if (!(await lockAuthSession(tx, expected.userId, expected.sessionId))) {
          throw unauthorized();
        }

        const sessions = await tx.$queryRaw<RevokedSessionEvidence[]>`
            SELECT
              id,
              "userId",
              "browserContextId",
              "isContextAuthoritative",
              "revokedAt"
            FROM "AuthSession"
            WHERE id = ${expected.sessionId}::uuid
              AND "userId" = ${expected.userId}::uuid
          `;

        if (sessions.length !== 1 || !sessions[0]) {
          throw unauthorized();
        }

        if (
          retry &&
          verifiedAuthorization.kind === 'RESTRICTED_REVOKED_RECONCILIATION'
        ) {
          const session = sessions[0];

          if (
            session.id !== expected.sessionId ||
            session.userId !== expected.userId ||
            session.browserContextId !== context.id ||
            session.isContextAuthoritative !== false ||
            !(session.revokedAt instanceof Date) ||
            !Number.isFinite(session.revokedAt.getTime())
          ) {
            throw unavailable();
          }

          // A committed release may be confirmed again,
          // but only with the exact retained credential.
          // No mutation or active session authority is permitted.
          const evidence = await tx.$queryRaw<Array<{ id: string }>>`
            WITH timing AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS now
            )
            SELECT s.id
            FROM "AuthSession" s
            JOIN "AuthBrowserContext" c
              ON c.id = s."browserContextId"
            CROSS JOIN timing
            WHERE s.id = ${expected.sessionId}::uuid
              AND s."userId" = ${expected.userId}::uuid
              AND c.id = ${context.id}::uuid
              AND c.status = 'ACTIVE'
              AND c.revision = ${contextProof.expectedRevision + 1n}
              AND c."expiresAt" > timing.now
              AND s."expiresAt" > timing.now
              AND s."revokedAt" IS NOT NULL
              AND s."revokedAt" = ${session.revokedAt}::timestamp
              AND s."revokedAt" <= timing.now
              AND s."lastUsedAt" <= s."revokedAt"
              AND s."isContextAuthoritative" = FALSE
              AND s."authorityReleasedAtRevision" =
                ${contextProof.expectedRevision + 1n}
              AND s."refreshTokenHash" =
                ${verifiedAuthorization.refreshHash}
              AND s."refreshCookieSlot" =
                ${verifiedAuthorization.refreshCookieSlot}
              AND s."refreshGeneration" IS NOT NULL
              AND s."refreshGeneration" >= 0
              AND NOT EXISTS (
                SELECT 1
                FROM "AuthSession" other
                WHERE other."browserContextId" = c.id
                  AND other."isContextAuthoritative" = TRUE
              )
          `;

          if (evidence.length !== 1 || evidence[0]?.id !== expected.sessionId) {
            throw unavailable();
          }

          return Object.freeze({
            contextRevision: context.revision,
          });
        }

        if (retry) {
          const evidence = await tx.$queryRaw<Array<{ id: string }>>`
            WITH timing AS MATERIALIZED (
              SELECT date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS now
            )
            SELECT s.id
            FROM "AuthSession" s
            JOIN "AuthBrowserContext" c
              ON c.id = s."browserContextId"
            CROSS JOIN timing
            WHERE s.id = ${expected.sessionId}::uuid
              AND s."userId" = ${expected.userId}::uuid
              AND c.id = ${context.id}::uuid
              AND c.status = 'ACTIVE'
              AND c.revision = ${contextProof.expectedRevision + 1n}
              AND c."expiresAt" > timing.now
              AND s."revokedAt" IS NOT NULL
              AND s."revokedAt" <= timing.now
              AND s."isContextAuthoritative" = FALSE
              AND s."authorityReleasedAtRevision" =
                ${contextProof.expectedRevision + 1n}
              AND NOT EXISTS (
                SELECT 1
                FROM "AuthSession" other
                WHERE other."browserContextId" = c.id
                  AND other."isContextAuthoritative" = TRUE
              )
          `;

          if (evidence.length !== 1 || evidence[0]?.id !== expected.sessionId) {
            throw unavailable();
          }

          return Object.freeze({
            contextRevision: context.revision,
          });
        }

        return executeLockedCoordinatedRevocation(
          tx,
          expected,
          context,
          sessions[0],
          contextProof.expectedRevision,
          verifiedAuthorization,
        );
      }, SESSION_TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Authentication reconciliation temporarily unavailable.',
      );
    }
  }
}

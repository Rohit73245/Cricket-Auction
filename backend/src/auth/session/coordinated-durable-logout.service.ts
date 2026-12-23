import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  CoordinatedExpiredLogoutResolutionService,
} from './coordinated-expired-logout-resolution.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { isValidUserId } from '../account/account-id.policy.js';

import {
  beginLockedOperation,
  validateFenceProof,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import { revalidateMutationBoundary } from '../operation/auth-operation-mutation-boundary.policy.js';

import { commitLockedLogoutOutcome } from '../operation/auth-logout-completion.policy.js';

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
import { isCanonicalRefreshTokenHash } from './refresh-token.policy.js';
import { isRefreshCookieSlot } from './coordinated-refresh-binding.policy.js';

import type {
  RevocationContextEvidence,
  RevokedSessionEvidence,
} from './coordinated-revocation-transition.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

function unavailable(): ConflictException {
  return new ConflictException('Authentication logout unavailable.');
}

@Injectable()
export class CoordinatedDurableLogoutService {
  private readonly credentials = new BrowserContextCredentialService();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Internal entry point only.
   *
   * Identity and authorization must originate from
   * trusted server-side authentication.
   *
   * No HTTP registration, credential issuance,
   * cookie mutation or legacy fallback.
   */
  async execute(
    identity: VerifiedRevocationIdentity,
    proof: OperationFenceProof,
    authorization: LockedRevocationAuthorization,
    requestedDeadline: Date,
  ): Promise<
    Readonly<{
      operationId: string;
      contextRevision: bigint;
      ownedRefreshCookieSlot: string;
    }>
  > {
    return this.executeInternal(
      identity,
      proof,
      authorization,
      requestedDeadline,
    );
  }

  /**
   * Reloaded logout recovery only.
   *
   * The exact confirmed logout operation, browser context
   * and retained current refresh credential jointly authorize
   * release of an already-revoked authoritative session.
   *
   * No client-supplied account or session identity is accepted.
   * Never authorizes active-session revocation or authentication.
   */
  async recoverReloadedRevokedLogout(
    proof: OperationFenceProof,
    expectedOperationId: string,
    refreshHash: string,
    refreshCookieSlot: string,
    requestedDeadline: Date,
  ): Promise<
    Readonly<{
      operationId: string;
      contextRevision: bigint;
      ownedRefreshCookieSlot: string;
    }>
  > {
    if (
      !isValidUserId(expectedOperationId) ||
      !isCanonicalRefreshTokenHash(refreshHash) ||
      !isRefreshCookieSlot(refreshCookieSlot)
    ) {
      throw unauthorized();
    }

    return this.executeInternal(
      null,
      proof,
      {
        kind: 'RESTRICTED_REVOKED_RECONCILIATION',
        refreshHash,
        refreshCookieSlot,
      },
      requestedDeadline,
      expectedOperationId,
    );
  }

  /**
   * Restricted expired-logout resolution.
   * The dedicated service owns the transaction,
   * context authentication and exact receipt verification.
   */
  async resolveExpiredLogout(
    ...args: Parameters<
      CoordinatedExpiredLogoutResolutionService['resolve']
    >
  ) {
    return new CoordinatedExpiredLogoutResolutionService(
      this.prisma,
    ).resolve(...args);
  }

  private async executeInternal(
    identity: VerifiedRevocationIdentity | null,
    proof: OperationFenceProof,
    authorization: LockedRevocationAuthorization,
    requestedDeadline: Date,
    recoveryOperationId?: string,
  ): Promise<
    Readonly<{
      operationId: string;
      contextRevision: bigint;
      ownedRefreshCookieSlot: string;
    }>
  > {
    const reloadedRecovery = recoveryOperationId !== undefined;

    if (
      (reloadedRecovery
        ? identity !== null ||
          authorization?.kind !== 'RESTRICTED_REVOKED_RECONCILIATION'
        : !identity ||
          !isValidUserId(identity.userId) ||
          !isValidUserId(identity.sessionId) ||
          (authorization?.kind !== 'VERIFIED_ACCESS' &&
            authorization?.kind !== 'RESTRICTED_ACCESS')) ||
      !proof ||
      proof.expectedKind !== 'SESSION_LOGOUT' ||
      !proof.context ||
      typeof proof.context.expectedRevision !== 'bigint' ||
      proof.context.expectedRevision < 0n ||
      proof.context.expectedRevision >= 9223372036854775807n ||
      !authorization ||
      !(requestedDeadline instanceof Date) ||
      !Number.isFinite(requestedDeadline.getTime())
    ) {
      throw unauthorized();
    }

    const suppliedIdentity = identity
      ? Object.freeze({
          userId: identity.userId.toLowerCase(),
          sessionId: identity.sessionId.toLowerCase(),
        })
      : null;

    const operationProof = Object.freeze({
      ...proof,
      context: Object.freeze({ ...proof.context }),
    });

    const verifiedAuthorization = Object.freeze({ ...authorization });

    const deadline = new Date(requestedDeadline.getTime());

    try {
      validateFenceProof(operationProof, this.credentials);

      return await this.prisma.$transaction(async (tx) => {
        await configureSessionTransaction(tx);

        const fence = await beginLockedOperation(
          tx,
          this.credentials,
          operationProof,
          deadline,
        );

        if (
          fence.kind !== 'SESSION_LOGOUT' ||
          fence.revision !== operationProof.context.expectedRevision
        ) {
          throw unavailable();
        }

        let expected = suppliedIdentity;

        if (reloadedRecovery) {
          if (
            fence.operationId !== recoveryOperationId ||
            verifiedAuthorization.kind !==
              'RESTRICTED_REVOKED_RECONCILIATION'
          ) {
            throw unauthorized();
          }

          // Context and operation locks are already held.
          // Discover exactly one eligible session, then acquire
          // the existing user and session locks before revalidation.
          const candidates = await tx.$queryRaw<
            Array<{ userId: string; sessionId: string }>
          >`
            SELECT s."userId", s.id AS "sessionId"
            FROM "AuthOperation" o
            JOIN "AuthBrowserContext" c
              ON c.id = o."contextId"
            JOIN "AuthPreparationRequest" p
              ON p."operationId" = o.id
            JOIN "AuthSession" s
              ON s."browserContextId" = c.id
            WHERE o.id = ${fence.operationId}::uuid
              AND c.id = ${fence.contextId}::uuid
              AND c.status = 'ACTIVE'
              AND c.revision = ${fence.revision}
              AND c."expiresAt" >
                (clock_timestamp() AT TIME ZONE 'UTC')
              AND o.kind = 'SESSION_LOGOUT'
              AND o.status = 'PROCESSING'
              AND o."expectedContextRevision" = c.revision
              AND o."credentialConfirmedAt" IS NOT NULL
              AND o."processingDeadlineAt" >
                (clock_timestamp() AT TIME ZONE 'UTC')
              AND o."expiresAt" >
                (clock_timestamp() AT TIME ZONE 'UTC')
              AND o."userId" IS NULL
              AND o."sessionId" IS NULL
              AND o."accountCommittedAt" IS NULL
              AND o."committedAt" IS NULL
              AND o."acknowledgedAt" IS NULL
              AND o."resolvedAt" IS NULL
              AND o."successorOperationId" IS NULL
              AND o."refreshOutcome" IS NULL
              AND p."contextId" = c.id
              AND p.kind = 'SESSION_LOGOUT'
              AND p.status = 'PREPARED'
              AND p."contextRevision" = c.revision
              AND p."cancelledAt" IS NULL
              AND s."isContextAuthoritative" = TRUE
              AND s."authorityReleasedAtRevision" IS NULL
              AND s."revokedAt" IS NOT NULL
              AND s."revokedAt" <=
                (clock_timestamp() AT TIME ZONE 'UTC')
              AND s."createdAt" <= o."createdAt"
              AND s."lastUsedAt" <= s."revokedAt"
              AND s."expiresAt" >
                (clock_timestamp() AT TIME ZONE 'UTC')
              AND s."refreshTokenHash" =
                ${verifiedAuthorization.refreshHash}
              AND s."refreshCookieSlot" =
                ${verifiedAuthorization.refreshCookieSlot}
              AND NOT EXISTS (
                SELECT 1 FROM "AuthSession" other
                WHERE other."browserContextId" = c.id
                  AND other.id <> s.id
                  AND other."isContextAuthoritative" = TRUE
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthOperation" other
                WHERE other."contextId" = c.id
                  AND other.id <> o.id
                  AND other.status IN (
                    'PREPARED',
                    'PROCESSING',
                    'ACCOUNT_COMMITTED',
                    'COMMITTED',
                    'RECOVERY_REQUIRED'
                  )
              )
              AND NOT EXISTS (
                SELECT 1
                FROM "AuthPreparationRequest" other
                LEFT JOIN "AuthOperation" linked
                  ON linked.id = other."operationId"
                WHERE other."contextId" = c.id
                  AND other.status = 'PREPARED'
                  AND other."operationId" IS DISTINCT FROM o.id
                  AND (
                    linked.id IS NULL
                    OR linked."contextId" IS DISTINCT FROM c.id
                    OR linked.status NOT IN (
                      'ACKNOWLEDGED',
                      'FAILED',
                      'CANCELLED',
                      'RECOVERED',
                      'HANDED_OFF'
                    )
                  )
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthSession" linked
                WHERE linked."creationOperationId" = o.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthRefreshTokenHistory" linked
                WHERE linked."rotationOperationId" = o.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthGoogleChallenge" linked
                WHERE linked."operationId" = o.id
                   OR linked."consumptionOperationId" = o.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthGoogleEnrollment" linked
                WHERE linked."operationId" = o.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuthOperation" linked
                WHERE linked."successorOperationId" = o.id
              )
          `;

          const candidate = candidates[0];

          if (
            candidates.length !== 1 ||
            !candidate ||
            !isValidUserId(candidate.userId) ||
            !isValidUserId(candidate.sessionId)
          ) {
            throw unauthorized();
          }

          expected = Object.freeze({
            userId: candidate.userId,
            sessionId: candidate.sessionId,
          });
        }

        if (!expected) {
          throw unauthorized();
        }

        if (!(await lockSessionUser(tx, expected.userId))) {
          throw unauthorized();
        }

        if (!(await lockAuthSession(tx, expected.userId, expected.sessionId))) {
          throw unauthorized();
        }

        const contexts = await tx.$queryRaw<RevocationContextEvidence[]>`
            SELECT
              id,
              status,
              revision,
              "expiresAt"
            FROM "AuthBrowserContext"
            WHERE id = ${fence.contextId}::uuid
          `;

        const sessions = await tx.$queryRaw<
          (RevokedSessionEvidence & { refreshCookieSlot: string | null })[]
        >`
            SELECT
              id,
              "userId",
              "browserContextId",
              "isContextAuthoritative",
              "revokedAt",
              "refreshCookieSlot"
            FROM "AuthSession"
            WHERE id = ${expected.sessionId}::uuid
              AND "userId" = ${expected.userId}::uuid
          `;

        if (
          contexts.length !== 1 ||
          !contexts[0] ||
          sessions.length !== 1 ||
          !sessions[0]
        ) {
          throw unauthorized();
        }

        const context = contexts[0];
        const session = sessions[0];

        if (
          context.id !== fence.contextId ||
          context.revision !== fence.revision ||
          session.id !== expected.sessionId ||
          session.userId !== expected.userId ||
          session.browserContextId !== fence.contextId ||
          session.isContextAuthoritative !== true
        ) {
          throw unauthorized();
        }

        // Independently reject active sessions after acquiring
        // the user and session locks. The revoked-only transaction
        // policy rechecks the exact retained refresh proof again.
        if (
          reloadedRecovery &&
          (
            verifiedAuthorization.kind !==
              'RESTRICTED_REVOKED_RECONCILIATION' ||
            !(session.revokedAt instanceof Date) ||
            !Number.isFinite(session.revokedAt.getTime()) ||
            session.refreshCookieSlot !==
              verifiedAuthorization.refreshCookieSlot
          )
        ) {
          throw unauthorized();
        }

        const ownedRefreshCookieSlot = session.refreshCookieSlot;

        if (!this.credentials.isValidCookieSlot(ownedRefreshCookieSlot)) {
          throw unavailable();
        }

        await revalidateMutationBoundary(tx, fence);

        // Select revoked-only reconciliation exclusively
        // from the independently verified authorization
        // and the exact session observed under lock.
        //
        // An expired access credential for an active session
        // remains subject to the existing logout policy.
        // A previously revoked session must instead prove
        // its exact retained current refresh credential.
        const lockedAuthorization: LockedRevocationAuthorization =
          verifiedAuthorization.kind === 'RESTRICTED_ACCESS' &&
          session.revokedAt !== null
            ? {
                kind: 'RESTRICTED_REVOKED_RECONCILIATION',
                refreshHash: verifiedAuthorization.refreshHash,
                refreshCookieSlot:
                  verifiedAuthorization.refreshCookieSlot,
              }
            : verifiedAuthorization;

        const revoked = await executeLockedCoordinatedRevocation(
          tx,
          expected,
          context,
          session,
          fence.revision,
          lockedAuthorization,
        );

        if (revoked.contextRevision !== fence.revision + 1n) {
          throw unavailable();
        }

        const completed = await commitLockedLogoutOutcome(
          tx,
          fence,
          expected.userId,
          expected.sessionId,
          revoked.contextRevision,
        );

        if (completed.contextRevision !== revoked.contextRevision) {
          throw unavailable();
        }

        return Object.freeze({
          operationId: fence.operationId,
          contextRevision: completed.contextRevision,
          ownedRefreshCookieSlot: ownedRefreshCookieSlot as string,
        });
      }, SESSION_TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }
  }
}

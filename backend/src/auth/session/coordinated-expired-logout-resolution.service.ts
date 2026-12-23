import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
  type BrowserContextLifecycleSnapshot,
} from '../browser-context/browser-context-lifecycle.policy.js';

import type {
  ContextProof,
} from '../operation/auth-operation-persistence.service.js';

import {
  isOperationTransitionAllowed,
} from '../operation/auth-operation-lifecycle.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  isRefreshCookieSlot,
} from './coordinated-refresh-binding.policy.js';

import {
  configureSessionTransaction,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  lockExpiredLogoutEvidence,
} from './coordinated-expired-logout-lock.policy.js';

import {
  executeLockedCoordinatedRevocation,
} from './coordinated-revocation-transaction.policy.js';

interface LockedContext extends BrowserContextLifecycleSnapshot {
  id: string;
  cookieSlot: string;
  credentialHash: string;
  now: Date;
}

export interface ExpiredLogoutResolutionReceipt {
  readonly operationId: string;
  readonly contextRevision: bigint;
  readonly ownedRefreshCookieSlot: string;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication logout unavailable.',
  );
}

function validDate(value: unknown): value is Date {
  return value instanceof Date &&
    Number.isFinite(value.getTime());
}

@Injectable()
export class CoordinatedExpiredLogoutResolutionService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal restricted recovery entry point.
   *
   * A first-time resolution requires an independently
   * authenticated context and exact retained refresh proof.
   *
   * A completed resolution can return its exact receipt
   * without an expired operation cookie, including when
   * the previous response already removed the refresh cookie.
   *
   * Receipt replay performs no mutation.
   * This service never authenticates a user.
   */
  async resolve(
    proof: ContextProof,
    operationId: string,
    operationSlot: string,
    refreshHash: string | null,
    refreshSlot: string,
  ): Promise<ExpiredLogoutResolutionReceipt> {
    if (
      !proof ||
      !this.credentials.isValidCookieSlot(proof.cookieSlot) ||
      !this.credentials.isValidCredential(proof.credential) ||
      typeof proof.expectedRevision !== 'bigint' ||
      proof.expectedRevision < 1n ||
      proof.expectedRevision >= 9223372036854775807n ||
      !isValidUserId(operationId) ||
      !this.credentials.isValidCookieSlot(operationSlot) ||
      !isRefreshCookieSlot(refreshSlot) ||
      (
        refreshHash !== null &&
        !isCanonicalRefreshTokenHash(refreshHash)
      )
    ) {
      throw unauthorized();
    }

    const contextProof = Object.freeze({ ...proof });

    const originalRevision = proof.expectedRevision;
    const nextRevision = originalRevision + 1n;

    try {
      return await this.prisma.$transaction(async (tx) => {
        await configureSessionTransaction(tx);

        const contexts = await tx.$queryRaw<LockedContext[]>`
          SELECT
            id,
            "cookieSlot",
            "credentialHash",
            status,
            revision,
            "createdAt",
            "expiresAt",
            (clock_timestamp() AT TIME ZONE 'UTC') AS now
          FROM "AuthBrowserContext"
          WHERE "cookieSlot" = ${contextProof.cookieSlot}
          FOR UPDATE
        `;

        const context = contexts[0];

        if (
          contexts.length !== 1 ||
          !context ||
          !isValidUserId(context.id) ||
          context.cookieSlot !== contextProof.cookieSlot ||
          !this.credentials.matchesCredential(
            contextProof.credential,
            context.credentialHash,
          ) ||
          !validDate(context.now) ||
          !isContextActiveWithinLifetime(
            context,
            context.now,
          )
        ) {
          throw unauthorized();
        }

        /*
         * A newer revision never authorizes execution.
         * Only exactly original + 1 can be considered
         * for the dedicated durable receipt.
         */
        if (context.revision === nextRevision) {
          return this.readReceipt(
            tx,
            context.id,
            originalRevision,
            operationId,
            operationSlot,
            refreshHash,
            refreshSlot,
          );
        }

        if (context.revision !== originalRevision) {
          throw unavailable();
        }

        /*
         * No missing-refresh-credential fallback
         * is permitted for first-time resolution.
         */
        if (refreshHash === null) {
          throw unauthorized();
        }

        const evidence = await lockExpiredLogoutEvidence(
          tx,
          this.credentials,
          contextProof,
          operationId,
          operationSlot,
          refreshHash,
          refreshSlot,
        );

        if (
          evidence.operationId !== operationId ||
          evidence.context.id !== context.id ||
          evidence.context.revision !== originalRevision ||
          evidence.session.revokedAt === null ||
          evidence.ownedRefreshCookieSlot !== refreshSlot
        ) {
          throw unavailable();
        }

        if (
          !isOperationTransitionAllowed(
            'SESSION_LOGOUT',
            'PREPARED',
            'RECOVERY_REQUIRED',
          ) ||
          !isOperationTransitionAllowed(
            'SESSION_LOGOUT',
            'RECOVERY_REQUIRED',
            'RECOVERED',
          )
        ) {
          throw unavailable();
        }

        // All context, operation, user and session locks
        // are held. No intermediate state is committed.

        const marked = await tx.$queryRaw<
          Array<{ id: string }>
        >`
          WITH timing AS MATERIALIZED (
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          )
          UPDATE "AuthOperation" o
          SET
            status = 'RECOVERY_REQUIRED',
            "updatedAt" = timing.now
          FROM timing, "AuthBrowserContext" c
          WHERE o.id = ${operationId}::uuid
            AND o."contextId" = ${context.id}::uuid
            AND o."recoveryCookieSlot" = ${operationSlot}
            AND o.kind = 'SESSION_LOGOUT'
            AND o.status = 'PREPARED'
            AND o."expectedContextRevision" = ${originalRevision}
            AND o."expiresAt" <= timing.now
            AND o."credentialConfirmedAt" >= o."createdAt"
            AND o."credentialConfirmedAt" < o."expiresAt"
            AND o."processingDeadlineAt" IS NULL
            AND o."committedAt" IS NULL
            AND o."accountCommittedAt" IS NULL
            AND o."acknowledgedAt" IS NULL
            AND o."resolvedAt" IS NULL
            AND o."userId" IS NULL
            AND o."sessionId" IS NULL
            AND o."successorOperationId" IS NULL
            AND o."refreshOutcome" IS NULL
            AND c.id = o."contextId"
            AND c.status = 'ACTIVE'
            AND c.revision = ${originalRevision}
            AND c."expiresAt" > timing.now
          RETURNING o.id
        `;

        if (
          marked.length !== 1 ||
          marked[0]?.id !== operationId
        ) {
          throw unavailable();
        }

        const released = await executeLockedCoordinatedRevocation(
          tx,
          evidence.identity,
          evidence.context,
          evidence.session,
          originalRevision,
          {
            kind: 'RESTRICTED_REVOKED_RECONCILIATION',
            refreshHash,
            refreshCookieSlot: refreshSlot,
          },
        );

        if (released.contextRevision !== nextRevision) {
          throw unavailable();
        }

        /*
         * Persist the exact resolution, not a fictitious
         * normal logout commit or acknowledgement.
         */
        const resolved = await tx.$queryRaw<
          Array<{
            operationId: string;
            contextRevision: bigint;
          }>
        >`
          WITH timing AS MATERIALIZED (
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          )
          UPDATE "AuthOperation" o
          SET
            status = 'RECOVERED',
            "resolvedAt" = timing.now,
            "updatedAt" = timing.now,
            "userId" = s."userId",
            "sessionId" = s.id
          FROM
            timing,
            "AuthBrowserContext" c,
            "AuthSession" s,
            "AuthPreparationRequest" p
          WHERE o.id = ${operationId}::uuid
            AND o."contextId" = ${context.id}::uuid
            AND o."recoveryCookieSlot" = ${operationSlot}
            AND o.kind = 'SESSION_LOGOUT'
            AND o.status = 'RECOVERY_REQUIRED'
            AND o."expectedContextRevision" = ${originalRevision}
            AND o."expiresAt" <= timing.now
            AND o."credentialConfirmedAt" >= o."createdAt"
            AND o."credentialConfirmedAt" < o."expiresAt"
            AND o."processingDeadlineAt" IS NULL
            AND o."accountCommittedAt" IS NULL
            AND o."committedAt" IS NULL
            AND o."acknowledgedAt" IS NULL
            AND o."resolvedAt" IS NULL
            AND o."userId" IS NULL
            AND o."sessionId" IS NULL
            AND o."successorOperationId" IS NULL
            AND o."refreshOutcome" IS NULL
            AND c.id = o."contextId"
            AND c.status = 'ACTIVE'
            AND c.revision = ${nextRevision}
            AND c."expiresAt" > timing.now
            AND p."operationId" = o.id
            AND p."contextId" = c.id
            AND p.kind = 'SESSION_LOGOUT'
            AND p.status = 'PREPARED'
            AND p."contextRevision" = ${originalRevision}
            AND p."cancelledAt" IS NULL
            AND s.id = ${evidence.identity.sessionId}::uuid
            AND s."userId" = ${evidence.identity.userId}::uuid
            AND s."browserContextId" = c.id
            AND s."isContextAuthoritative" = FALSE
            AND s."authorityReleasedAtRevision" = ${nextRevision}
            AND s."revokedAt" = ${evidence.session.revokedAt}::timestamp
            AND s."revokedAt" <= timing.now
            AND s."expiresAt" > timing.now
            AND s."lastUsedAt" <= s."revokedAt"
            AND s."refreshTokenHash" = ${refreshHash}
            AND s."refreshCookieSlot" = ${refreshSlot}
            AND NOT EXISTS (
              SELECT 1 FROM "AuthSession" other
              WHERE other."browserContextId" = c.id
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
          RETURNING
            o.id AS "operationId",
            c.revision AS "contextRevision"
        `;

        if (
          resolved.length !== 1 ||
          resolved[0]?.operationId !== operationId ||
          resolved[0]?.contextRevision !== nextRevision
        ) {
          throw unavailable();
        }

        /*
         * Verify the persisted receipt inside the same
         * transaction before allowing commit.
         */
        return this.readReceipt(
          tx,
          context.id,
          originalRevision,
          operationId,
          operationSlot,
          refreshHash,
          refreshSlot,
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
        'Authentication logout temporarily unavailable.',
      );
    }
  }

  /*
   * Read-only exact receipt.
   *
   * The caller independently authenticated and locked
   * the context. Only the special expired-resolution
   * record is accepted, not any generic RECOVERED outcome.
   */
  private async readReceipt(
    tx: Prisma.TransactionClient,
    contextId: string,
    revision: bigint,
    operationId: string,
    operationSlot: string,
    refreshHash: string | null,
    refreshSlot: string,
  ): Promise<ExpiredLogoutResolutionReceipt> {
    const nextRevision = revision + 1n;

    const receipts = await tx.$queryRaw<
      ExpiredLogoutResolutionReceipt[]
    >`
      SELECT
        o.id AS "operationId",
        c.revision AS "contextRevision",
        s."refreshCookieSlot" AS "ownedRefreshCookieSlot"
      FROM "AuthOperation" o
      JOIN "AuthBrowserContext" c
        ON c.id = o."contextId"
      JOIN "AuthSession" s
        ON s.id = o."sessionId"
      JOIN "AuthPreparationRequest" p
        ON p."operationId" = o.id
      WHERE o.id = ${operationId}::uuid
        AND c.id = ${contextId}::uuid
        AND o."recoveryCookieSlot" = ${operationSlot}
        AND o.kind = 'SESSION_LOGOUT'
        AND o.status = 'RECOVERED'
        AND o."expectedContextRevision" = ${revision}
        AND c.status = 'ACTIVE'
        AND c.revision = ${nextRevision}
        AND c."expiresAt" >
          (clock_timestamp() AT TIME ZONE 'UTC')
        AND o."resolvedAt" >= o."expiresAt"
        AND o."resolvedAt" <=
          (clock_timestamp() AT TIME ZONE 'UTC')
        AND o."credentialConfirmedAt" >= o."createdAt"
        AND o."credentialConfirmedAt" < o."expiresAt"
        AND o."processingDeadlineAt" IS NULL
        AND o."accountCommittedAt" IS NULL
        AND o."committedAt" IS NULL
        AND o."acknowledgedAt" IS NULL
        AND o."successorOperationId" IS NULL
        AND o."refreshOutcome" IS NULL
        AND p."contextId" = c.id
        AND p.kind = 'SESSION_LOGOUT'
        AND p.status = 'PREPARED'
        AND p."contextRevision" = ${revision}
        AND p."cancelledAt" IS NULL
        AND s."userId" = o."userId"
        AND s."browserContextId" = c.id
        AND s."isContextAuthoritative" = FALSE
        AND s."authorityReleasedAtRevision" = ${nextRevision}
        AND s."revokedAt" IS NOT NULL
        AND s."revokedAt" <= o."resolvedAt"
        AND s."createdAt" <= o."createdAt"
        AND s."lastUsedAt" <= s."revokedAt"
        AND s."refreshCookieSlot" = ${refreshSlot}
        AND (
          ${refreshHash}::text IS NULL
          OR s."refreshTokenHash" = ${refreshHash}
        )
        AND NOT EXISTS (
          SELECT 1 FROM "AuthSession" other
          WHERE other."browserContextId" = c.id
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
    `;

    const receipt = receipts[0];

    if (
      receipts.length !== 1 ||
      !receipt ||
      receipt.operationId !== operationId ||
      receipt.contextRevision !== nextRevision ||
      receipt.ownedRefreshCookieSlot !== refreshSlot
    ) {
      throw unavailable();
    }

    return Object.freeze({
      operationId,
      contextRevision: nextRevision,
      ownedRefreshCookieSlot: refreshSlot,
    });
  }
}

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import type {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
  type BrowserContextLifecycleSnapshot,
} from '../browser-context/browser-context-lifecycle.policy.js';

import type {
  ContextProof,
} from '../operation/auth-operation-persistence.service.js';

import type {
  OperationAbandonmentSnapshot,
} from '../operation/auth-operation-abandonment.policy.js';

import {
  isExpiredLogoutResolutionCandidate,
} from '../operation/auth-expired-logout-resolution.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  isRefreshCookieSlot,
} from './coordinated-refresh-binding.policy.js';

import {
  verifyLockedRevokedRefreshProof,
} from './coordinated-revoked-refresh-proof.policy.js';

import type {
  VerifiedRevocationIdentity,
} from './coordinated-revocation-binding.policy.js';

import type {
  RevocationContextEvidence,
  RevokedSessionEvidence,
} from './coordinated-revocation-transition.policy.js';

interface LockedContext extends BrowserContextLifecycleSnapshot {
  id: string;
  cookieSlot: string;
  credentialHash: string;
  now: Date;
}

interface Candidate extends OperationAbandonmentSnapshot {
  operationId: string;
  contextId: string;
  operationSlot: string;
  candidateUserId: string;
  candidateSessionId: string;
  candidateRevokedAt: Date;
  candidateRefreshSlot: string;
  databaseNow: Date;
}

export interface ExpiredLogoutLockedEvidence {
  readonly operationId: string;
  readonly context: RevocationContextEvidence;
  readonly identity: VerifiedRevocationIdentity;
  readonly session: RevokedSessionEvidence;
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

/*
 * This query does not acquire additional locks.
 * The caller holds the browser context and operation locks.
 * The same query must be repeated after user/session locking.
 */
async function readCandidate(
  tx: Prisma.TransactionClient,
  contextId: string,
  revision: bigint,
  operationId: string,
  operationSlot: string,
  refreshHash: string,
  refreshSlot: string,
): Promise<Candidate> {
  const rows = await tx.$queryRaw<Candidate[]>`
    SELECT
      o.id AS "operationId",
      o."contextId",
      o."recoveryCookieSlot" AS "operationSlot",
      o.kind,
      o.status,
      o."expectedContextRevision",
      o."createdAt",
      o."expiresAt",
      o."credentialConfirmedAt",
      o."processingDeadlineAt",
      o."accountCommittedAt",
      o."committedAt",
      o."acknowledgedAt",
      o."resolvedAt",
      o."userId",
      o."sessionId",
      o."successorOperationId",
      o."refreshOutcome",
      s."userId" AS "candidateUserId",
      s.id AS "candidateSessionId",
      s."revokedAt" AS "candidateRevokedAt",
      s."refreshCookieSlot" AS "candidateRefreshSlot",
      (clock_timestamp() AT TIME ZONE 'UTC') AS "databaseNow",
      (
        EXISTS (
          SELECT 1 FROM "AuthSession" linked
          WHERE linked."creationOperationId" = o.id
        )
        OR EXISTS (
          SELECT 1 FROM "AuthRefreshTokenHistory" linked
          WHERE linked."rotationOperationId" = o.id
        )
        OR EXISTS (
          SELECT 1 FROM "AuthGoogleChallenge" linked
          WHERE linked."operationId" = o.id
             OR linked."consumptionOperationId" = o.id
        )
        OR EXISTS (
          SELECT 1 FROM "AuthGoogleEnrollment" linked
          WHERE linked."operationId" = o.id
        )
        OR EXISTS (
          SELECT 1 FROM "AuthOperation" linked
          WHERE linked."successorOperationId" = o.id
        )
      ) AS "hasLinkedMutation"
    FROM "AuthOperation" o
    JOIN "AuthBrowserContext" c
      ON c.id = o."contextId"
    JOIN "AuthPreparationRequest" p
      ON p."operationId" = o.id
    JOIN "AuthSession" s
      ON s."browserContextId" = c.id
    WHERE o.id = ${operationId}::uuid
      AND o."recoveryCookieSlot" = ${operationSlot}
      AND c.id = ${contextId}::uuid
      AND c.status = 'ACTIVE'
      AND c.revision = ${revision}
      AND c."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND o.kind = 'SESSION_LOGOUT'
      AND o.status = 'PREPARED'
      AND o."expectedContextRevision" = c.revision
      AND o."expiresAt" <=
        (clock_timestamp() AT TIME ZONE 'UTC')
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
      AND s."refreshTokenHash" = ${refreshHash}
      AND s."refreshCookieSlot" = ${refreshSlot}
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
  `;

  const row = rows[0];

  if (
    rows.length !== 1 ||
    !row ||
    row.operationId !== operationId ||
    row.contextId !== contextId ||
    row.operationSlot !== operationSlot ||
    !isValidUserId(row.candidateUserId) ||
    !isValidUserId(row.candidateSessionId) ||
    row.candidateRefreshSlot !== refreshSlot ||
    !validDate(row.candidateRevokedAt) ||
    !validDate(row.databaseNow) ||
    row.candidateRevokedAt.getTime() >
      row.databaseNow.getTime() ||
    !isExpiredLogoutResolutionCandidate(
      row,
      revision,
      row.databaseNow,
    )
  ) {
    throw unauthorized();
  }

  return row;
}

/**
 * Internal, transaction-scoped verification only.
 *
 * Must be called inside the same database transaction
 * that will perform the separately authorized resolution.
 *
 * No expired operation credential is authenticated.
 * No active session can be selected.
 * No operation or session is mutated.
 * No credential is issued or persisted.
 *
 * Lock order:
 * browser context -> operation -> user -> session.
 */
export async function lockExpiredLogoutEvidence(
  tx: Prisma.TransactionClient,
  credentials: BrowserContextCredentialService,
  proof: ContextProof,
  operationId: string,
  operationSlot: string,
  refreshHash: string,
  refreshSlot: string,
): Promise<ExpiredLogoutLockedEvidence> {
  if (
    !proof ||
    !credentials.isValidCookieSlot(proof.cookieSlot) ||
    !credentials.isValidCredential(proof.credential) ||
    typeof proof.expectedRevision !== 'bigint' ||
    proof.expectedRevision < 1n ||
    proof.expectedRevision >= 9223372036854775807n ||
    !isValidUserId(operationId) ||
    !credentials.isValidCookieSlot(operationSlot) ||
    !isCanonicalRefreshTokenHash(refreshHash) ||
    !isRefreshCookieSlot(refreshSlot)
  ) {
    throw unauthorized();
  }

  const revision = proof.expectedRevision;
  const contextSlot = proof.cookieSlot;
  const contextCredential = proof.credential;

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
    WHERE "cookieSlot" = ${contextSlot}
    FOR UPDATE
  `;

  const locked = contexts[0];

  if (
    contexts.length !== 1 ||
    !locked ||
    !isValidUserId(locked.id) ||
    locked.cookieSlot !== contextSlot ||
    !credentials.matchesCredential(
      contextCredential,
      locked.credentialHash,
    ) ||
    !validDate(locked.now) ||
    locked.revision !== revision ||
    !isContextActiveWithinLifetime(
      locked,
      locked.now,
    )
  ) {
    throw unauthorized();
  }

  const operations = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    SELECT id
    FROM "AuthOperation"
    WHERE id = ${operationId}::uuid
      AND "contextId" = ${locked.id}::uuid
      AND "recoveryCookieSlot" = ${operationSlot}
      AND kind = 'SESSION_LOGOUT'
      AND status = 'PREPARED'
      AND "expectedContextRevision" = ${revision}
    FOR UPDATE
  `;

  if (
    operations.length !== 1 ||
    operations[0]?.id !== operationId
  ) {
    throw unavailable();
  }

  const args = [
    locked.id,
    revision,
    operationId,
    operationSlot,
    refreshHash,
    refreshSlot,
  ] as const;

  const initial = await readCandidate(tx, ...args);

  if (
    !(await lockSessionUser(
      tx,
      initial.candidateUserId,
    ))
  ) {
    throw unauthorized();
  }

  if (
    !(await lockAuthSession(
      tx,
      initial.candidateUserId,
      initial.candidateSessionId,
    ))
  ) {
    throw unauthorized();
  }

  const verified = await readCandidate(tx, ...args);

  if (
    verified.candidateUserId !== initial.candidateUserId ||
    verified.candidateSessionId !== initial.candidateSessionId ||
    verified.candidateRevokedAt.getTime() !==
      initial.candidateRevokedAt.getTime() ||
    verified.createdAt.getTime() !==
      initial.createdAt.getTime() ||
    verified.expiresAt.getTime() !==
      initial.expiresAt.getTime() ||
    verified.credentialConfirmedAt?.getTime() !==
      initial.credentialConfirmedAt?.getTime()
  ) {
    throw unavailable();
  }

  const identity = Object.freeze({
    userId: verified.candidateUserId,
    sessionId: verified.candidateSessionId,
  });

  const context = Object.freeze({
    id: locked.id,
    status: locked.status,
    revision,
    expiresAt: locked.expiresAt,
  });

  const session = Object.freeze({
    id: identity.sessionId,
    userId: identity.userId,
    browserContextId: context.id,
    isContextAuthoritative: true,
    revokedAt: verified.candidateRevokedAt,
  });

  await verifyLockedRevokedRefreshProof(
    tx,
    identity,
    context,
    session,
    revision,
    refreshHash,
    refreshSlot,
  );

  return Object.freeze({
    operationId,
    identity,
    context,
    session,
    ownedRefreshCookieSlot: refreshSlot,
  });
}

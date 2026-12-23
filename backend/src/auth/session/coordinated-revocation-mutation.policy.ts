import { ConflictException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import type { VerifiedRevocationIdentity } from './coordinated-revocation-binding.policy.js';

import {
  planRevokedAuthorityRelease,
  type RevocationContextEvidence,
  type RevokedSessionEvidence,
} from './coordinated-revocation-transition.policy.js';

function conflict(): ConflictException {
  return new ConflictException('Authentication reconciliation unavailable.');
}

/**
 * Internal transactional mutation only.
 *
 * Caller must authenticate the exact identity and browser
 * context, configure the transaction and hold the relevant
 * context, user and session locks in the established order.
 *
 * Evidence must originate from locked database rows.
 *
 * Any exception must abort the enclosing transaction.
 * Returned revision is provisional until commit.
 *
 * Does not authorize logout, issue credentials, rotate
 * refresh tokens or modify existing revocation timestamps.
 */
export async function releaseLockedRevokedAuthority(
  tx: Prisma.TransactionClient,
  identity: VerifiedRevocationIdentity,
  context: RevocationContextEvidence,
  session: RevokedSessionEvidence,
  expectedRevision: bigint,
  databaseNow: Date,
): Promise<bigint> {
  const transition = planRevokedAuthorityRelease(
    identity,
    context,
    session,
    expectedRevision,
    databaseNow,
  );

  if (transition.kind !== 'RELEASE_REVOKED_AUTHORITY') {
    throw conflict();
  }

  const released = await tx.$queryRaw<Array<{ id: string }>>`
    WITH timing AS MATERIALIZED (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthSession" s
    SET
      "isContextAuthoritative" = FALSE,
      "authorityReleasedAtRevision" = (
        SELECT release_context.revision + 1
        FROM "AuthBrowserContext" release_context
        WHERE release_context.id = s."browserContextId"
      ),
      "updatedAt" = timing.now
    FROM timing, "AuthBrowserContext" c
    WHERE s.id = ${identity.sessionId}::uuid
      AND s."userId" = ${identity.userId}::uuid
      AND s."browserContextId" = ${context.id}::uuid
      AND s."isContextAuthoritative" = TRUE
      AND s."authorityReleasedAtRevision" IS NULL
      AND s."revokedAt" IS NOT NULL
      AND s."revokedAt" = ${session.revokedAt}::timestamp
      AND s."revokedAt" <= timing.now
      AND s."updatedAt" <= timing.now
      AND s."lastUsedAt" <= s."revokedAt"
      AND c.id = s."browserContextId"
      AND c.status = 'ACTIVE'
      AND c.revision = ${expectedRevision}
      AND c."expiresAt" > timing.now
      AND c."expiresAt" = ${context.expiresAt}::timestamp
      AND c."updatedAt" <= timing.now
      AND NOT EXISTS (
        SELECT 1
        FROM "AuthSession" other
        WHERE other."browserContextId" = c.id
          AND other.id <> s.id
          AND other."isContextAuthoritative" = TRUE
      )
    RETURNING s.id
  `;

  if (released.length !== 1 || released[0]?.id !== identity.sessionId) {
    throw conflict();
  }

  const advanced = await tx.$queryRaw<Array<{ revision: bigint }>>`
    WITH timing AS MATERIALIZED (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    UPDATE "AuthBrowserContext" c
    SET
      revision = c.revision + 1,
      "updatedAt" = timing.now
    FROM timing, "AuthSession" s
    WHERE c.id = ${context.id}::uuid
      AND c.status = 'ACTIVE'
      AND c.revision = ${expectedRevision}
      AND c."expiresAt" > timing.now
      AND c."expiresAt" = ${context.expiresAt}::timestamp
      AND c."updatedAt" <= timing.now
      AND s.id = ${identity.sessionId}::uuid
      AND s."userId" = ${identity.userId}::uuid
      AND s."browserContextId" = c.id
      AND s."isContextAuthoritative" = FALSE
      AND s."revokedAt" IS NOT NULL
      AND s."revokedAt" = ${session.revokedAt}::timestamp
      AND s."revokedAt" <= timing.now
      AND NOT EXISTS (
        SELECT 1
        FROM "AuthSession" other
        WHERE other."browserContextId" = c.id
          AND other."isContextAuthoritative" = TRUE
      )
    RETURNING c.revision
  `;

  if (
    advanced.length !== 1 ||
    advanced[0]?.revision !== transition.nextRevision
  ) {
    throw conflict();
  }

  return transition.nextRevision;
}

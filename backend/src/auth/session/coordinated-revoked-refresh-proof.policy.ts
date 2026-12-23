import { UnauthorizedException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  matchesLockedRevocationBinding,
  type VerifiedRevocationIdentity,
  type LockedRevocationContext,
} from './coordinated-revocation-binding.policy.js';

import type { RevokedSessionEvidence } from './coordinated-revocation-transition.policy.js';

import { isCanonicalRefreshTokenHash } from './refresh-token.policy.js';

import {
  isRefreshCookieSlot,
  isRefreshGeneration,
} from './coordinated-refresh-binding.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

/**
 * Internal revoked-only refresh credential proof.
 *
 * Requires independently verified signed identity,
 * authenticated browser context, and existing
 * context, user and session transaction locks.
 *
 * A retained refresh credential may identify only
 * the exact already-revoked authoritative session.
 *
 * Never authorizes active-session revocation,
 * restoration, token issuance or protected access.
 *
 * Historical refresh credentials are not accepted.
 * This policy performs no database mutation.
 */
export async function verifyLockedRevokedRefreshProof(
  tx: Prisma.TransactionClient,
  identity: VerifiedRevocationIdentity,
  context: LockedRevocationContext,
  session: RevokedSessionEvidence,
  expectedRevision: bigint,
  presentedHash: unknown,
  presentedCookieSlot: unknown,
): Promise<void> {
  if (
    !matchesLockedRevocationBinding(
      identity,
      context,
      session,
      expectedRevision,
    ) ||
    !(session.revokedAt instanceof Date) ||
    !Number.isFinite(session.revokedAt.getTime()) ||
    !isCanonicalRefreshTokenHash(presentedHash) ||
    !isRefreshCookieSlot(presentedCookieSlot)
  ) {
    throw unauthorized();
  }

  const rows = await tx.$queryRaw<
    Array<{
      sessionId: string;
      userId: string;
      contextId: string;
      revision: bigint;
      refreshGeneration: bigint;
      refreshCookieSlot: string;
    }>
  >`
    SELECT
      s.id AS "sessionId",
      s."userId",
      c.id AS "contextId",
      c.revision,
      s."refreshGeneration",
      s."refreshCookieSlot"
    FROM "AuthSession" s
    JOIN "AuthBrowserContext" c
      ON c.id = s."browserContextId"
    WHERE s.id = ${identity.sessionId}::uuid
      AND s."userId" = ${identity.userId}::uuid
      AND c.id = ${context.id}::uuid
      AND c.revision = ${expectedRevision}
      AND c.status = 'ACTIVE'
      AND c."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NOT NULL
      AND s."revokedAt" = ${session.revokedAt}::timestamp
      AND s."revokedAt" <=
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s."authorityReleasedAtRevision" IS NULL
      AND s."lastUsedAt" <= s."revokedAt"
      AND NOT EXISTS (
        SELECT 1
        FROM "AuthSession" other
        WHERE other."browserContextId" = c.id
          AND other.id <> s.id
          AND other."isContextAuthoritative" = TRUE
      )
      AND s."expiresAt" >
        (clock_timestamp() AT TIME ZONE 'UTC')
      AND s."refreshTokenHash" = ${presentedHash}
      AND s."refreshCookieSlot" = ${presentedCookieSlot}
  `;

  const row = rows[0];

  if (
    rows.length !== 1 ||
    !row ||
    row.sessionId !== identity.sessionId ||
    row.userId !== identity.userId ||
    row.contextId !== context.id ||
    row.revision !== expectedRevision ||
    row.refreshCookieSlot !== presentedCookieSlot ||
    !isRefreshGeneration(row.refreshGeneration)
  ) {
    throw unauthorized();
  }
}

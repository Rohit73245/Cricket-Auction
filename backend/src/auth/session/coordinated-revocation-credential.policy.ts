import { UnauthorizedException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  matchesLockedRevocationBinding,
  type VerifiedRevocationIdentity,
  type LockedRevocationContext,
  type LockedRevocationSession,
} from './coordinated-revocation-binding.policy.js';

import { isCanonicalRefreshTokenHash } from './refresh-token.policy.js';

import {
  isRefreshCookieSlot,
  isRefreshGeneration,
} from './coordinated-refresh-binding.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

/**
 * Internal restricted-logout credential verification.
 *
 * Caller must independently verify the signed session
 * identity and browser-context credential, configure
 * the transaction and acquire context, user and
 * session locks in the established order.
 *
 * Only the current authoritative refresh credential
 * is accepted. Historical credentials are never
 * consulted. No mutation or credential issuance occurs.
 *
 * Final revocation must independently revalidate
 * session activity and transaction boundaries.
 */
export async function verifyLockedRevocationCredential(
  tx: Prisma.TransactionClient,
  identity: VerifiedRevocationIdentity,
  context: LockedRevocationContext,
  session: LockedRevocationSession,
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
      AND s."revokedAt" IS NULL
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

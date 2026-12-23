import { ConflictException, UnauthorizedException } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  matchesLockedRevocationBinding,
  type VerifiedRevocationIdentity,
} from './coordinated-revocation-binding.policy.js';

import {
  type RevocationContextEvidence,
  type RevokedSessionEvidence,
} from './coordinated-revocation-transition.policy.js';

import { verifyLockedRevocationCredential } from './coordinated-revocation-credential.policy.js';

import { verifyLockedRevokedRefreshProof } from './coordinated-revoked-refresh-proof.policy.js';

import { releaseLockedRevokedAuthority } from './coordinated-revocation-mutation.policy.js';

import { revokeLockedSession } from './session-revocation.policy.js';

export type LockedRevocationAuthorization =
  | { readonly kind: 'VERIFIED_ACCESS' }
  | {
      readonly kind: 'RESTRICTED_ACCESS';
      readonly refreshHash: string;
      readonly refreshCookieSlot: string;
    }
  | { readonly kind: 'VERIFIED_RECONCILIATION' }
  | {
      readonly kind: 'RESTRICTED_REVOKED_RECONCILIATION';
      readonly refreshHash: string;
      readonly refreshCookieSlot: string;
    };

function unavailable(): ConflictException {
  return new ConflictException('Authentication reconciliation unavailable.');
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

/**
 * Internal orchestration only.
 *
 * Authorization variants must originate exclusively
 * from trusted server-side authentication.
 *
 * Caller must configure and own the transaction,
 * authenticate the browser context and acquire
 * all required locks in the established order.
 *
 * Never catch failures inside the enclosing transaction.
 * Return the outcome externally only after commit.
 */
export async function executeLockedCoordinatedRevocation(
  tx: Prisma.TransactionClient,
  identity: VerifiedRevocationIdentity,
  context: RevocationContextEvidence,
  session: RevokedSessionEvidence,
  expectedRevision: bigint,
  authorization: LockedRevocationAuthorization,
): Promise<Readonly<{ contextRevision: bigint }>> {
  if (
    !matchesLockedRevocationBinding(
      identity,
      context,
      session,
      expectedRevision,
    ) ||
    context.status !== 'ACTIVE' ||
    !Number.isFinite(context.expiresAt.getTime()) ||
    expectedRevision >= 9223372036854775807n
  ) {
    throw unavailable();
  }

  if (
    authorization?.kind !== 'VERIFIED_ACCESS' &&
    authorization?.kind !== 'RESTRICTED_ACCESS' &&
    authorization?.kind !== 'VERIFIED_RECONCILIATION' &&
    authorization?.kind !== 'RESTRICTED_REVOKED_RECONCILIATION'
  ) {
    throw unauthorized();
  }

  if (
    authorization.kind === 'VERIFIED_RECONCILIATION' &&
    session.revokedAt === null
  ) {
    throw unavailable();
  }

  if (authorization.kind === 'RESTRICTED_ACCESS') {
    if (session.revokedAt !== null) {
      throw unauthorized();
    }

    await verifyLockedRevocationCredential(
      tx,
      identity,
      context,
      session,
      expectedRevision,
      authorization.refreshHash,
      authorization.refreshCookieSlot,
    );
  }

  if (authorization.kind === 'RESTRICTED_REVOKED_RECONCILIATION') {
    // This authorization must never revoke an active session.
    if (session.revokedAt === null) {
      throw unauthorized();
    }

    // Retained refresh evidence must match the exact
    // already-revoked authoritative session under lock.
    await verifyLockedRevokedRefreshProof(
      tx,
      identity,
      context,
      session,
      expectedRevision,
      authorization.refreshHash,
      authorization.refreshCookieSlot,
    );
  }

  if (session.revokedAt === null) {
    const outcome =
      authorization.kind === 'RESTRICTED_ACCESS'
        ? await revokeLockedSession(
            tx,
            identity.userId,
            identity.sessionId,
            true,
          )
        : await revokeLockedSession(tx, identity.userId, identity.sessionId);

    if (!outcome) {
      throw unauthorized();
    }
  }

  const rows = await tx.$queryRaw<
    Array<{
      revokedAt: Date;
      databaseNow: Date;
    }>
  >`
    WITH timing AS MATERIALIZED (
      SELECT date_trunc(
        'milliseconds',
        clock_timestamp() AT TIME ZONE 'UTC'
      ) AS now
    )
    SELECT
      s."revokedAt",
      timing.now AS "databaseNow"
    FROM "AuthSession" s
    JOIN "AuthBrowserContext" c
      ON c.id = s."browserContextId"
    CROSS JOIN timing
    WHERE s.id = ${identity.sessionId}::uuid
      AND s."userId" = ${identity.userId}::uuid
      AND c.id = ${context.id}::uuid
      AND c.revision = ${expectedRevision}
      AND c.status = 'ACTIVE'
      AND c."expiresAt" > timing.now
      AND s."isContextAuthoritative" = TRUE
      AND s."revokedAt" IS NOT NULL
      AND s."revokedAt" <= timing.now
  `;

  const evidence = rows[0];

  if (
    rows.length !== 1 ||
    !evidence ||
    !(evidence.revokedAt instanceof Date) ||
    !(evidence.databaseNow instanceof Date) ||
    !Number.isFinite(evidence.revokedAt.getTime()) ||
    !Number.isFinite(evidence.databaseNow.getTime()) ||
    (session.revokedAt !== null &&
      session.revokedAt.getTime() !== evidence.revokedAt.getTime())
  ) {
    throw unavailable();
  }

  const contextRevision = await releaseLockedRevokedAuthority(
    tx,
    identity,
    context,
    {
      ...session,
      revokedAt: evidence.revokedAt,
    },
    expectedRevision,
    evidence.databaseNow,
  );

  return Object.freeze({ contextRevision });
}

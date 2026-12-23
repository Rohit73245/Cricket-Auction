import {
  matchesLockedRevocationBinding,
  type VerifiedRevocationIdentity,
  type LockedRevocationContext,
  type LockedRevocationSession,
} from './coordinated-revocation-binding.policy.js';

const MAX_REVISION = 9223372036854775807n;

export interface RevokedSessionEvidence extends LockedRevocationSession {
  readonly revokedAt: Date | null;
}

export interface RevocationContextEvidence extends LockedRevocationContext {
  readonly status: string;
  readonly expiresAt: Date;
}

export type RevocationTransition =
  | {
      readonly kind: 'RELEASE_REVOKED_AUTHORITY';
      readonly previousRevision: bigint;
      readonly nextRevision: bigint;
    }
  | {
      readonly kind: 'REJECTED';
    };

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/**
 * Internal transition planning only.
 *
 * Requires verified identity, authenticated context,
 * authoritative locked rows and database-derived time.
 *
 * Does not authorize logout or mutate the database.
 * The caller must perform the conditional mutation
 * within the same transaction and lock scope.
 */
export function planRevokedAuthorityRelease(
  identity: VerifiedRevocationIdentity,
  context: RevocationContextEvidence,
  session: RevokedSessionEvidence,
  expectedRevision: bigint,
  databaseNow: Date,
): RevocationTransition {
  if (
    !matchesLockedRevocationBinding(
      identity,
      context,
      session,
      expectedRevision,
    ) ||
    context.status !== 'ACTIVE' ||
    !validDate(databaseNow) ||
    !validDate(context.expiresAt) ||
    context.expiresAt <= databaseNow ||
    !validDate(session.revokedAt) ||
    session.revokedAt > databaseNow ||
    expectedRevision >= MAX_REVISION
  ) {
    return { kind: 'REJECTED' };
  }

  return {
    kind: 'RELEASE_REVOKED_AUTHORITY',
    previousRevision: expectedRevision,
    nextRevision: expectedRevision + 1n,
  };
}

/**
 * Internal identity-binding policy for coordinated revocation.
 *
 * Inputs must originate from verified authentication evidence
 * and authoritative database rows locked by the caller.
 *
 * This policy does not authenticate credentials, acquire locks,
 * validate refresh tokens, mutate rows or authorize logout.
 */

export interface VerifiedRevocationIdentity {
  readonly userId: string;
  readonly sessionId: string;
}

export interface LockedRevocationContext {
  readonly id: string;
  readonly revision: bigint;
}

export interface LockedRevocationSession {
  readonly id: string;
  readonly userId: string;
  readonly browserContextId: string | null;
  readonly isContextAuthoritative: boolean;
}

const MAX_REVISION = 9223372036854775807n;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isCanonicalId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value)
  );
}

function isValidRevision(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= MAX_REVISION;
}

/**
 * Checks identity, context ownership and exact revision only.
 *
 * A true result is necessary but insufficient for mutation.
 * The caller must independently verify credential authority,
 * lifecycle, expiry and all transaction-specific requirements.
 */
export function matchesLockedRevocationBinding(
  identity: VerifiedRevocationIdentity,
  context: LockedRevocationContext,
  session: LockedRevocationSession,
  expectedRevision: bigint,
): boolean {
  if (!identity || !context || !session) {
    return false;
  }

  return (
    isCanonicalId(identity.userId) &&
    isCanonicalId(identity.sessionId) &&
    isCanonicalId(context.id) &&
    isCanonicalId(session.id) &&
    isCanonicalId(session.userId) &&
    isCanonicalId(session.browserContextId) &&
    isValidRevision(expectedRevision) &&
    isValidRevision(context.revision) &&
    context.revision === expectedRevision &&
    session.id === identity.sessionId &&
    session.userId === identity.userId &&
    session.browserContextId === context.id &&
    session.isContextAuthoritative === true
  );
}

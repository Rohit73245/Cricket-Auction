/**
 * Client-side structural validation for canonical
 * 32-byte, unpadded Base64URL one-time tokens.
 *
 * This does not establish authenticity, expiry,
 * ownership or consumption status.
 * Those checks remain exclusively server-side.
 */

const TOKEN_LENGTH = 43;

// For 32 bytes, the final Base64URL character
// must have two zero padding bits.
const CANONICAL_TOKEN =
  /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function isCanonicalOneTimeToken(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length === TOKEN_LENGTH &&
    CANONICAL_TOKEN.test(value)
  );
}

/**
 * Accept only the expected email-link fragment.
 * Reject duplicate parameters, additional fields,
 * encoded aliases and malformed credentials.
 *
 * Never log or persist the supplied fragment.
 */
export function parseOneTimeTokenFragment(
  fragment: unknown,
): string | null {
  if (
    typeof fragment !== 'string' ||
    fragment.length !== 50 ||
    !fragment.startsWith('#token=')
  ) {
    return null;
  }

  const token = fragment.slice(7);

  return isCanonicalOneTimeToken(token)
    ? token
    : null;
}

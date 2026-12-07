export const REFRESH_TOKEN_POLICY = Object.freeze({
  randomBytes: 32,
  tokenEncoding: 'base64url',
  tokenLength: 43,
  hashAlgorithm: 'sha256',
  hashEncoding: 'hex',
  hashLength: 64,
  concurrentRefreshToleranceMs: 5000,
} as const);

const INVALID_TOKEN_CHARACTER_PATTERN =
  /[^A-Za-z0-9_-]/;

const INVALID_HASH_CHARACTER_PATTERN =
  /[^0-9a-f]/;

export function isCanonicalRefreshToken(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string'
    || value.length !== REFRESH_TOKEN_POLICY.tokenLength
    || INVALID_TOKEN_CHARACTER_PATTERN.test(value)
  ) {
    return false;
  }

  const decoded = Buffer.from(
    value,
    REFRESH_TOKEN_POLICY.tokenEncoding,
  );

  try {
    return (
      decoded.length === REFRESH_TOKEN_POLICY.randomBytes
      && decoded.toString(
        REFRESH_TOKEN_POLICY.tokenEncoding,
      ) === value
    );
  } finally {
    decoded.fill(0);
  }
}

export function isCanonicalRefreshTokenHash(
  value: unknown,
): value is string {
  return (
    typeof value === 'string'
    && value.length === REFRESH_TOKEN_POLICY.hashLength
    && !INVALID_HASH_CHARACTER_PATTERN.test(value)
  );
}

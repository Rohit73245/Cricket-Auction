export const PASSWORD_HASH_POLICY = Object.freeze({
  algorithm: 'argon2id',
  version: 0x13,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
  saltLength: 16,
  hashLength: 32,
  maxEncodedLength: 128,
  maxConcurrentOperations: 2,
  maxQueuedOperations: 20,
  maxQueueWaitMs: 3000,
});

const ENCODED_PREFIX =
  '$argon2id$v=19$m=65536,t=3,p=1$';

const BASE64_PATTERN =
  /^[A-Za-z0-9+/]+$/;

function isCanonicalBase64(
  value: string,
  expectedBytes: number,
): boolean {
  const expectedLength =
    Math.ceil(expectedBytes * 8 / 6);

  if (
    value.length !== expectedLength ||
    !BASE64_PATTERN.test(value)
  ) {
    return false;
  }

  const decoded = Buffer.from(value, 'base64');

  return (
    decoded.length === expectedBytes &&
    decoded.toString('base64')
      .replace(/=+$/, '') === value
  );
}

export function isSupportedPasswordHash(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length >
      PASSWORD_HASH_POLICY.maxEncodedLength ||
    !value.startsWith(ENCODED_PREFIX)
  ) {
    return false;
  }

  const fields = value
    .slice(ENCODED_PREFIX.length)
    .split('$');

  if (fields.length !== 2) {
    return false;
  }

  const [salt, digest] = fields;

  return (
    isCanonicalBase64(
      salt,
      PASSWORD_HASH_POLICY.saltLength,
    ) &&
    isCanonicalBase64(
      digest,
      PASSWORD_HASH_POLICY.hashLength,
    )
  );
}

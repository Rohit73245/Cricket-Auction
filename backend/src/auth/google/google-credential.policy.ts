import { timingSafeEqual } from 'node:crypto';

import {
  normalizeEmail,
  normalizeFullName,
} from '../validation/account-validation.policy.js';

export const GOOGLE_CREDENTIAL_POLICY = Object.freeze({
  maxTokenLength: 8192,
  maxSubjectLength: 255,
  nonceLength: 43,
  clockSkewSeconds: 60,
  maxTokenLifetimeSeconds: 3600,
});

export type GoogleEmailOwnership =
  | 'GOOGLE_AUTHORITATIVE'
  | 'LOCAL_VERIFICATION_REQUIRED';

export type VerifiedGoogleIdentity = Readonly<{
  subject: string;
  email: string;
  emailOwnership: GoogleEmailOwnership;
  fullName: string | null;
}>;

/**
 * Classifies ownership after cryptographic and claim verification.
 * Third-party Google emails require independent local verification.
 */
function classifyGoogleEmailOwnership(
  email: string,
  hostedDomain: unknown,
): GoogleEmailOwnership {
  const domain = email.slice(email.lastIndexOf('@') + 1);

  if (domain === 'gmail.com') {
    return 'GOOGLE_AUTHORITATIVE';
  }

  if (
    typeof hostedDomain !== 'string' ||
    hostedDomain.length === 0 ||
    hostedDomain.length > 253 ||
    hostedDomain.trim() !== hostedDomain ||
    /[^A-Za-z0-9.-]/.test(hostedDomain)
  ) {
    return 'LOCAL_VERIFICATION_REQUIRED';
  }

  const normalized = hostedDomain.toLowerCase();
  const labels = normalized.split('.');

  if (
    labels.length < 2 ||
    labels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    ) ||
    normalized !== domain
  ) {
    return 'LOCAL_VERIFICATION_REQUIRED';
  }

  return 'GOOGLE_AUTHORITATIVE';
}

function isCanonicalBase64Url(value: string): boolean {
  if (
    value.length === 0 ||
    /[^A-Za-z0-9_-]/.test(value)
  ) {
    return false;
  }

  return (
    Buffer.from(value, 'base64url')
      .toString('base64url') === value
  );
}

export function isValidGoogleCredential(
  value: unknown,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > GOOGLE_CREDENTIAL_POLICY.maxTokenLength
  ) {
    return false;
  }

  const parts = value.split('.');

  return (
    parts.length === 3 &&
    parts.every(isCanonicalBase64Url)
  );
}

export function isValidGoogleNonce(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length === GOOGLE_CREDENTIAL_POLICY.nonceLength &&
    isCanonicalBase64Url(value) &&
    Buffer.from(value, 'base64url').length === 32
  );
}

export function isValidGoogleSubject(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= GOOGLE_CREDENTIAL_POLICY.maxSubjectLength &&
    !/[^\x21-\x7E]/.test(value)
  );
}

function noncesMatch(
  actual: unknown,
  expected: unknown,
): boolean {
  if (
    !isValidGoogleNonce(actual) ||
    !isValidGoogleNonce(expected)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(actual, 'ascii'),
    Buffer.from(expected, 'ascii'),
  );
}

function isValidTimestamp(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

/**
 * Validates claims AFTER cryptographic verification by Google.
 *
 * The expected nonce must originate from a trusted server-side
 * challenge, not directly from an untrusted request.
 *
 * This function does not consume the nonce, authenticate a
 * session, link accounts or establish token authenticity.
 */
export function validateVerifiedGoogleClaims(
  payload: unknown,
  expectedAudience: unknown,
  expectedNonce: unknown,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): VerifiedGoogleIdentity | null {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    typeof expectedAudience !== 'string' ||
    expectedAudience.length === 0 ||
    !isValidGoogleNonce(expectedNonce) ||
    !isValidTimestamp(nowSeconds)
  ) {
    return null;
  }

  const claims = payload as Record<string, unknown>;

  if (
    claims.iss !== 'https://accounts.google.com' &&
    claims.iss !== 'accounts.google.com'
  ) {
    return null;
  }

  if (claims.aud !== expectedAudience) {
    return null;
  }

  if (
    claims.azp !== undefined &&
    claims.azp !== expectedAudience
  ) {
    return null;
  }

  if (
    !isValidGoogleSubject(claims.sub) ||
    claims.email_verified !== true ||
    typeof claims.email !== 'string'
  ) {
    return null;
  }

  if (
    !isValidTimestamp(claims.iat) ||
    !isValidTimestamp(claims.exp)
  ) {
    return null;
  }

  if (
    claims.exp <= nowSeconds ||
    claims.exp <= claims.iat ||
    claims.iat >
      nowSeconds + GOOGLE_CREDENTIAL_POLICY.clockSkewSeconds ||
    claims.exp - claims.iat >
      GOOGLE_CREDENTIAL_POLICY.maxTokenLifetimeSeconds
  ) {
    return null;
  }

  if (!noncesMatch(claims.nonce, expectedNonce)) {
    return null;
  }

  const email = normalizeEmail(claims.email);

  if (!email) {
    return null;
  }

  return Object.freeze({
    subject: claims.sub,
    email,
    fullName: normalizeFullName(claims.name),
    emailOwnership: classifyGoogleEmailOwnership(
      email,
      claims.hd,
    ),
  });
}

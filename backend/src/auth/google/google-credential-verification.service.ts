import { createHash as createIdentityDigestHash } from 'node:crypto';
import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { OAuth2Client } from 'google-auth-library';

import {
  isValidGoogleCredential,
  isValidGoogleNonce,
  validateVerifiedGoogleClaims,
  type VerifiedGoogleIdentity,
} from './google-credential.policy.js';

export type GoogleIdTokenVerifier = Pick<
  OAuth2Client,
  'verifyIdToken'
>;

// Runtime provenance is private to this module.
// Structurally identical objects are not verification evidence.
// Weak keys avoid retaining abandoned authentication attempts.
const verifiedIdentityEvidence = new WeakMap<
  VerifiedGoogleIdentity,
  Readonly<{
    nonce: string;
    expiresAtSeconds: number;
  }>
>();

export function getVerifiedGoogleSubject(
  identity: unknown,
  expectedNonce: unknown,
): string | null {
  if (
    identity === null
    || typeof identity !== 'object'
    || !isValidGoogleNonce(expectedNonce)
  ) {
    return null;
  }

  const verified = identity as VerifiedGoogleIdentity;
  const evidence = verifiedIdentityEvidence.get(verified);

  if (
    !evidence
    || evidence.nonce !== expectedNonce
    || evidence.expiresAtSeconds <= Math.floor(Date.now() / 1000)
  ) {
    return null;
  }

  return verified.subject;
}

function invalidCredential(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid Google authentication credential.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

/**
 * Verifies Google ID tokens without issuing sessions,
 * modifying accounts or consuming authentication challenges.
 *
 * The expected nonce must be supplied by a trusted
 * server-side challenge service.
 *
 * Public authentication must additionally enforce atomic
 * challenge consumption and browser-bound replay protection.
 */
@Injectable()
export class GoogleCredentialVerificationService {
  constructor(
    private readonly verifier: GoogleIdTokenVerifier,
    private readonly clientId: string | null,
  ) {}

  async verify(
    credential: unknown,
    expectedNonce: unknown,
  ): Promise<VerifiedGoogleIdentity> {
    const clientId = this.clientId;

    if (
      typeof clientId !== 'string' ||
      clientId.length === 0 ||
      clientId.trim() !== clientId ||
      /[^\x21-\x7E]/.test(clientId)
    ) {
      throw unavailable();
    }

    if (
      !isValidGoogleCredential(credential) ||
      !isValidGoogleNonce(expectedNonce)
    ) {
      throw invalidCredential();
    }

    let payload: unknown;

    try {
      const ticket = await this.verifier.verifyIdToken({
        idToken: credential,
        audience: clientId,
      });

      payload = ticket.getPayload();
    } catch {
      // Google library errors may include credential details.
      // Never expose or log the original exception.
      throw invalidCredential();
    }

    let identity: VerifiedGoogleIdentity | null;

    try {
      identity = validateVerifiedGoogleClaims(
        payload,
        clientId,
        expectedNonce,
      );
    } catch {
      throw unavailable();
    }

    if (!identity) {
      throw invalidCredential();
    }

    // Claims have already passed cryptographic and policy validation.
    const expiresAtSeconds =
      (payload as { exp: number }).exp;

    verifiedIdentityEvidence.set(
      identity,
      Object.freeze({
        nonce: expectedNonce,
        expiresAtSeconds,
      }),
    );

    return identity;
  }
}


/**
 * Versioned digest of trusted, nonce-bound Google identity evidence.
 * Never accepts caller-constructed identity objects.
 * Never persists the raw Google ID token.
 */
export function getVerifiedGoogleIdentityDigest(
  identity: unknown,
  expectedNonce: unknown,
): string | null {
  const subject = getVerifiedGoogleSubject(
    identity,
    expectedNonce,
  );

  if (subject === null) {
    return null;
  }

  const verified = identity as VerifiedGoogleIdentity;

  const canonical = JSON.stringify([
    'google-identity-evidence-v1',
    subject,
    verified.email,
    verified.emailOwnership,
    verified.fullName,
  ]);

  return createIdentityDigestHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');
}

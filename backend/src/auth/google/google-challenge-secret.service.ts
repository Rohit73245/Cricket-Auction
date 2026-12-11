import {
  createHash,
  randomBytes,
} from 'node:crypto';

import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

export const GOOGLE_CHALLENGE_SECRET_POLICY = Object.freeze({
  randomBytes: 32,
  secretLength: 43,
  hashLength: 64,
  ttlSeconds: 300,
});

export type GoogleChallengeSecrets = Readonly<{
  nonce: string;
  nonceHash: string;
  browserBinding: string;
  browserBindingHash: string;
}>;

type SecretPurpose = 'nonce' | 'browser-binding';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function invalidChallenge(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google authentication challenge.',
  );
}

function hashSecret(
  purpose: SecretPurpose,
  secret: unknown,
): string {
  if (!isValidGoogleNonce(secret)) {
    throw invalidChallenge();
  }

  try {
    return createHash('sha256')
      .update(
        `cricket-auction:google-challenge:v1:${purpose}:`,
        'utf8',
      )
      .update(secret, 'ascii')
      .digest('hex');
  } catch {
    throw unavailable();
  }
}

/**
 * Generates independent Google challenge secrets.
 *
 * Raw secrets must never be persisted or logged.
 * The nonce is intended for the Google authentication flow.
 * The browser-binding secret is intended only for a
 * protected HttpOnly cookie.
 *
 * This service does not persist, consume or authenticate
 * challenges and does not independently prevent replay.
 */
@Injectable()
export class GoogleChallengeSecretService {
  generate(): GoogleChallengeSecrets {
    try {
      const nonce = randomBytes(
        GOOGLE_CHALLENGE_SECRET_POLICY.randomBytes,
      ).toString('base64url');

      const browserBinding = randomBytes(
        GOOGLE_CHALLENGE_SECRET_POLICY.randomBytes,
      ).toString('base64url');

      if (
        !isValidGoogleNonce(nonce) ||
        !isValidGoogleNonce(browserBinding) ||
        nonce === browserBinding
      ) {
        throw unavailable();
      }

      return Object.freeze({
        nonce,
        nonceHash: this.hashNonce(nonce),
        browserBinding,
        browserBindingHash:
          this.hashBrowserBinding(browserBinding),
      });
    } catch {
      throw unavailable();
    }
  }

  hashNonce(value: unknown): string {
    return hashSecret('nonce', value);
  }

  hashBrowserBinding(value: unknown): string {
    return hashSecret('browser-binding', value);
  }
}

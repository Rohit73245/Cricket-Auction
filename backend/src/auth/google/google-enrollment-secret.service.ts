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

export const GOOGLE_ENROLLMENT_SECRET_POLICY = Object.freeze({
  randomBytes: 32,
  secretLength: 43,
  hashLength: 64,
  ttlSeconds: 300,
} as const);

export type GoogleEnrollmentSecrets = Readonly<{
  token: string;
  tokenHash: string;
  browserBinding: string;
  browserBindingHash: string;
}>;

type SecretPurpose = 'token' | 'browser-binding';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function invalidEnrollment(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google enrollment.',
  );
}

function generateSecret(): string {
  let bytes: Buffer | undefined;

  try {
    bytes = randomBytes(
      GOOGLE_ENROLLMENT_SECRET_POLICY.randomBytes,
    );

    if (
      bytes.length !==
      GOOGLE_ENROLLMENT_SECRET_POLICY.randomBytes
    ) {
      throw unavailable();
    }

    const secret = bytes.toString('base64url');

    if (!isValidGoogleNonce(secret)) {
      throw unavailable();
    }

    return secret;
  } finally {
    bytes?.fill(0);
  }
}

function hashSecret(
  purpose: SecretPurpose,
  value: unknown,
): string {
  if (!isValidGoogleNonce(value)) {
    throw invalidEnrollment();
  }

  try {
    const hash = createHash('sha256')
      .update(
        `cricket-auction:google-enrollment:v1:${purpose}:`,
        'utf8',
      )
      .update(value, 'ascii')
      .digest('hex');

    if (
      hash.length !==
        GOOGLE_ENROLLMENT_SECRET_POLICY.hashLength ||
      /[^0-9a-f]/.test(hash)
    ) {
      throw unavailable();
    }

    return hash;
  } catch {
    throw unavailable();
  }
}

/**
 * Internal enrollment secret generation.
 *
 * Raw secrets must never be persisted or logged.
 * Browser binding must be delivered through a protected
 * HttpOnly cookie.
 *
 * This service does not issue or consume enrollment records,
 * verify Google credentials or authenticate accounts.
 */
@Injectable()
export class GoogleEnrollmentSecretService {
  generate(): GoogleEnrollmentSecrets {
    try {
      const token = generateSecret();
      const browserBinding = generateSecret();

      if (token === browserBinding) {
        throw unavailable();
      }

      return Object.freeze({
        token,
        tokenHash: this.hashToken(token),
        browserBinding,
        browserBindingHash:
          this.hashBrowserBinding(browserBinding),
      });
    } catch {
      throw unavailable();
    }
  }

  hashToken(value: unknown): string {
    return hashSecret('token', value);
  }

  hashBrowserBinding(value: unknown): string {
    return hashSecret('browser-binding', value);
  }
}

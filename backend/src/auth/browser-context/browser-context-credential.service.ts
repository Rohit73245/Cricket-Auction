import { Injectable } from '@nestjs/common';
import {
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const CREDENTIAL_BYTES = 32;
const SLOT_BYTES = 32;

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SLOT_PATTERN = /^[a-f0-9]{64}$/;

export interface GeneratedBrowserCredential {
  readonly credential: string;
  readonly credentialHash: string;
  readonly cookieSlot: string;
}

@Injectable()
export class BrowserContextCredentialService {
  generate(): GeneratedBrowserCredential {
    const credential =
      randomBytes(CREDENTIAL_BYTES).toString('base64url');

    const cookieSlot =
      randomBytes(SLOT_BYTES).toString('hex');

    return Object.freeze({
      credential,
      credentialHash: this.hashCredential(credential),
      cookieSlot,
    });
  }

  isValidCredential(value: unknown): value is string {
    if (
      typeof value !== 'string' ||
      value.length !== 43 ||
      !CREDENTIAL_PATTERN.test(value)
    ) {
      return false;
    }

    const decoded = Buffer.from(value, 'base64url');

    return (
      decoded.length === CREDENTIAL_BYTES &&
      decoded.toString('base64url') === value
    );
  }

  isValidHash(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.length === 64 &&
      HASH_PATTERN.test(value)
    );
  }

  isValidCookieSlot(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.length === 64 &&
      SLOT_PATTERN.test(value)
    );
  }

  hashCredential(credential: unknown): string {
    if (!this.isValidCredential(credential)) {
      throw new TypeError('Invalid authentication credential');
    }

    return createHash('sha256')
      .update(credential, 'ascii')
      .digest('hex');
  }

  matchesCredential(
    credential: unknown,
    expectedHash: unknown,
  ): boolean {
    if (
      !this.isValidCredential(credential) ||
      !this.isValidHash(expectedHash)
    ) {
      return false;
    }

    const actual = Buffer.from(
      this.hashCredential(credential),
      'hex',
    );

    const expected = Buffer.from(expectedHash, 'hex');

    return timingSafeEqual(actual, expected);
  }
}

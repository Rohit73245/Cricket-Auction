import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

/**
 * Synthetic Argon2id hash generated once using the current
 * password hashing policy. Its plaintext is not retained.
 *
 * This hash is not associated with any user account and
 * must never be used to authorize authentication.
 */
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$i2R1yoboiOC6I8Yw6gnpiw$ZlsOumQjZfrO601Lb6aBzCvAc/NkG17417BGP3A7svc';

@Injectable()
export class DummyPasswordVerificationService {
  constructor(
    private readonly passwords: PasswordHashService,
  ) {}

  /**
   * Performs comparable password verification work for
   * accounts that cannot authenticate using a stored hash.
   *
   * The caller supplies a validated login password.
   * The verification result is deliberately discarded.
   *
   * Completion does not indicate successful authentication.
   */
  async verify(password: string): Promise<void> {
    if (!isSupportedPasswordHash(DUMMY_PASSWORD_HASH)) {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }

    try {
      await this.passwords.verifyPassword(
        password,
        DUMMY_PASSWORD_HASH,
      );
    } catch {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }
  }
}

import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { randomBytes } from 'node:crypto';

import * as argon2 from 'argon2';

import {
  isValidPassword,
} from '../validation/account-validation.policy.js';

import {
  PASSWORD_HASH_POLICY,
  isSupportedPasswordHash,
} from './password-hash.policy.js';

import {
  PasswordOperationQueueService,
} from './password-operation-queue.service.js';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class PasswordHashService {
  constructor(
    private readonly queue:
      PasswordOperationQueueService,
  ) {}

  async hashPassword(
    password: unknown,
  ): Promise<string> {
    if (
      typeof password !== 'string' ||
      !isValidPassword(password)
    ) {
      throw new BadRequestException(
        'Invalid authentication request.',
      );
    }

    return this.queue.run(async () => {
      try {
        const encoded = await argon2.hash(
          password,
          {
            type: argon2.argon2id,
            version: PASSWORD_HASH_POLICY.version,
            memoryCost:
              PASSWORD_HASH_POLICY.memoryCost,
            timeCost:
              PASSWORD_HASH_POLICY.timeCost,
            parallelism:
              PASSWORD_HASH_POLICY.parallelism,
            hashLength:
              PASSWORD_HASH_POLICY.hashLength,
            salt: randomBytes(
              PASSWORD_HASH_POLICY.saltLength,
            ),
          },
        );

        if (!isSupportedPasswordHash(encoded)) {
          throw unavailable();
        }

        return encoded;
      } catch {
        throw unavailable();
      }
    });
  }

  needsRehash(encodedHash: unknown): boolean {
    if (!isSupportedPasswordHash(encodedHash)) {
      throw unavailable();
    }

    try {
      return argon2.needsRehash(encodedHash, {
        version: PASSWORD_HASH_POLICY.version,
        memoryCost: PASSWORD_HASH_POLICY.memoryCost,
        timeCost: PASSWORD_HASH_POLICY.timeCost,
        parallelism: PASSWORD_HASH_POLICY.parallelism,
      });
    } catch {
      throw unavailable();
    }
  }

  async verifyPassword(
    password: unknown,
    encodedHash: unknown,
  ): Promise<boolean> {
    if (
      typeof password !== 'string' ||
      !isValidPassword(password) ||
      !isSupportedPasswordHash(encodedHash)
    ) {
      return false;
    }

    return this.queue.run(async () => {
      try {
        return await argon2.verify(
          encodedHash,
          password,
        );
      } catch {
        throw unavailable();
      }
    });
  }
}

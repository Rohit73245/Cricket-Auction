import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  AUTH_INDIVIDUAL_RATE_LIMITS,
} from './auth-rate-limit.policy.js';

const SESSION_REFRESH_POLICY =
  AUTH_INDIVIDUAL_RATE_LIMITS.refreshToken;

const SESSION_REFRESH_LIMIT =
  SESSION_REFRESH_POLICY.limit;

const SESSION_REFRESH_TTL_MS =
  SESSION_REFRESH_POLICY.ttl;
const SESSION_REFRESH_BLOCK_MS = 0;
const SESSION_REFRESH_NAMESPACE = 'auth-refresh-session';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

/**
 * Session-scoped refresh request limiter.
 *
 * Call only after trusted session identification and
 * locked token ownership revalidation.
 *
 * Never use an unverified client-provided session ID.
 * Never use the presented refresh token as a storage key.
 *
 * Replay revocation must not be prevented by this limiter.
 */
@Injectable()
export class SessionRefreshRateLimitService {
  constructor(
    private readonly storage: ThrottlerStorage,
  ) {}

  async assertAllowed(sessionId: unknown): Promise<void> {
    if (!isValidUserId(sessionId)) {
      throw unavailable();
    }

    const key =
      `${SESSION_REFRESH_NAMESPACE}:${sessionId.toLowerCase()}`;

    let blocked: boolean;

    try {
      const result = await this.storage.increment(
        key,
        SESSION_REFRESH_TTL_MS,
        SESSION_REFRESH_LIMIT,
        SESSION_REFRESH_BLOCK_MS,
        SESSION_REFRESH_NAMESPACE,
      );

      if (
        !result ||
        typeof result.isBlocked !== 'boolean' ||
        !Number.isSafeInteger(result.totalHits) ||
        result.totalHits < 1 ||
        result.isBlocked !==
          (result.totalHits > SESSION_REFRESH_LIMIT)
      ) {
        throw unavailable();
      }

      blocked = result.isBlocked;
    } catch {
      throw unavailable();
    }

    if (blocked) {
      throw new HttpException(
        'Too many authentication requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}

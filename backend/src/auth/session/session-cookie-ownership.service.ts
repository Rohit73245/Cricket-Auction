import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  identifyRefreshToken,
} from './session-transaction.policy.js';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class SessionCookieOwnershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
  ) {}

  /**
   * Read-only cookie ownership classification.
   *
   * The caller must already have verified the signed
   * access-token identity.
   *
   * Current and historical refresh tokens can identify
   * cookie ownership, including for revoked sessions.
   *
   * This operation does not authenticate a refresh token,
   * authorize resource access, or permit token rotation.
   */
  async belongsToSession(
    presentedToken: unknown,
    userId: unknown,
    sessionId: unknown,
  ): Promise<boolean> {
    if (
      !isValidUserId(userId)
      || !isValidUserId(sessionId)
    ) {
      throw unavailable();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedSessionId = sessionId.toLowerCase();

    if (presentedToken === null) {
      return false;
    }

    let tokenHash: string;

    try {
      tokenHash =
        this.refreshTokens.hashPresentedToken(
          presentedToken,
        );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        return false;
      }

      throw unavailable();
    }

    try {
      // One statement snapshot covers both current
      // credentials and historical token ownership.
      const identity = await identifyRefreshToken(
        this.prisma,
        tokenHash,
      );

      if (identity === null) {
        return false;
      }

      return (
        identity.userId === normalizedUserId
        && identity.sessionId === normalizedSessionId
      );
    } catch {
      throw unavailable();
    }
  }
}

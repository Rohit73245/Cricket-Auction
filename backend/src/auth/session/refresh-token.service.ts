import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  createHash,
  randomBytes,
} from 'node:crypto';

import {
  REFRESH_TOKEN_POLICY,
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

export interface GeneratedRefreshToken {
  readonly token: string;
  readonly tokenHash: string;
}

function refreshTokenUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Refresh token operation unavailable.',
  );
}

@Injectable()
export class RefreshTokenService {
  generate(): GeneratedRefreshToken {
    let bytes: Buffer | undefined;

    try {
      bytes = randomBytes(
        REFRESH_TOKEN_POLICY.randomBytes,
      );

      if (
        bytes.length !== REFRESH_TOKEN_POLICY.randomBytes
      ) {
        throw refreshTokenUnavailable();
      }

      const token = bytes.toString(
        REFRESH_TOKEN_POLICY.tokenEncoding,
      );

      if (!isCanonicalRefreshToken(token)) {
        throw refreshTokenUnavailable();
      }

      const tokenHash = this.hashCanonicalToken(token);

      return Object.freeze({
        token,
        tokenHash,
      });
    } catch {
      throw refreshTokenUnavailable();
    } finally {
      bytes?.fill(0);
    }
  }

  hashPresentedToken(value: unknown): string {
    if (!isCanonicalRefreshToken(value)) {
      throw new UnauthorizedException(
        'Invalid refresh token.',
      );
    }

    return this.hashCanonicalToken(value);
  }

  private hashCanonicalToken(token: string): string {
    try {
      const tokenHash = createHash(
        REFRESH_TOKEN_POLICY.hashAlgorithm,
      )
        .update(token, 'utf8')
        .digest(REFRESH_TOKEN_POLICY.hashEncoding);

      if (!isCanonicalRefreshTokenHash(tokenHash)) {
        throw refreshTokenUnavailable();
      }

      return tokenHash;
    } catch {
      throw refreshTokenUnavailable();
    }
  }
}

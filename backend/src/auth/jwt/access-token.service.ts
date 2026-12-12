import {
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { JwtService } from '@nestjs/jwt';

import { randomUUID } from 'node:crypto';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

export interface AccessTokenIdentity {
  readonly userId: string;
  readonly sessionId: string;
}

export interface IssuedAccessToken {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
}

export interface VerifiedAccessToken {
  readonly userId: string;
  readonly sessionId: string;
  readonly tokenId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const JWT_PATTERN =
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const MAX_TOKEN_LENGTH = 4096;

const ACCESS_TOKEN_CLAIMS = new Set([
  'sub',
  'sid',
  'jti',
  'type',
  'iss',
  'aud',
  'iat',
  'exp',
]);

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string'
    && UUID_V4_PATTERN.test(value)
  );
}

function isTimestamp(
  value: unknown,
): value is number {
  return (
    typeof value === 'number'
    && Number.isSafeInteger(value)
    && value > 0
  );
}

function invalidToken(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired access token.',
  );
}

@Injectable()
export class AccessTokenService {
  constructor(
    @Inject(JwtService)
    private readonly jwt: JwtService,

    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  async issue(
    identity: AccessTokenIdentity,
  ): Promise<IssuedAccessToken> {
    if (
      !identity
      || !isUuid(identity.userId)
      || !isUuid(identity.sessionId)
    ) {
      throw new TypeError(
        'Invalid access token identity.',
      );
    }

    const accessToken = await this.jwt.signAsync(
      {
        sid: identity.sessionId,
        type: 'access',
      },
      {
        algorithm: 'HS256',
        subject: identity.userId,
        jwtid: randomUUID(),
        issuer: this.config.jwt.issuer,
        audience: this.config.jwt.audience,
        expiresIn:
          this.config.jwt.accessTokenTtlSeconds,
        mutatePayload: false,
        noTimestamp: false,
      },
    );

    return Object.freeze({
      accessToken,
      tokenType: 'Bearer' as const,
      expiresIn:
        this.config.jwt.accessTokenTtlSeconds,
    });
  }

  async verify(
    token: string,
  ): Promise<VerifiedAccessToken> {
    return this.verifyToken(token, false);
  }

  /**
   * Verifies a signed access token for logout only.
   *
   * An expired token is not sufficient authorization:
   * the caller must transactionally validate the current
   * refresh credential against the same active session.
   *
   * Never use this method for protected resource access.
   */
  async verifyForLogout(
    token: string,
  ): Promise<VerifiedAccessToken> {
    return this.verifyToken(token, true);
  }

  /**
   * Verify signed identity evidence for established-session refresh.
   *
   * Expired access tokens may identify the expected session only.
   * This method must never authorize protected resource access.
   * The refresh workflow must independently validate the refresh
   * credential against the same user and session before mutation.
   */
  async verifyForRefresh(
    token: string,
  ): Promise<VerifiedAccessToken> {
    return this.verifyToken(token, true);
  }

  private async verifyToken(
    token: string,
    allowExpiredForLogout: boolean,
  ): Promise<VerifiedAccessToken> {
    if (
      typeof token !== 'string'
      || token.length === 0
      || token.length > MAX_TOKEN_LENGTH
      || !JWT_PATTERN.test(token)
    ) {
      throw invalidToken();
    }

    try {
      const now = Math.floor(Date.now() / 1000);

      const claims =
        await this.jwt.verifyAsync<
          Record<string, unknown>
        >(token, {
          algorithms: ['HS256'],
          issuer: this.config.jwt.issuer,
          audience: this.config.jwt.audience,
          maxAge: allowExpiredForLogout
            ? 30 * 24 * 60 * 60
            : this.config.jwt.accessTokenTtlSeconds,
          ignoreExpiration: allowExpiredForLogout,
          ignoreNotBefore: false,
          clockTolerance: 0,
          clockTimestamp: now,
        });

      if (
        !claims
        || typeof claims !== 'object'
        || Array.isArray(claims)
      ) {
        throw invalidToken();
      }

      const keys = Object.keys(claims);

      if (
        keys.length !== ACCESS_TOKEN_CLAIMS.size
        || keys.some(
          key => !ACCESS_TOKEN_CLAIMS.has(key),
        )
      ) {
        throw invalidToken();
      }

      const {
        sub,
        sid,
        jti,
        type,
        iss,
        aud,
        iat,
        exp,
      } = claims;

      if (
        !isUuid(sub)
        || !isUuid(sid)
        || !isUuid(jti)
        || type !== 'access'
        || iss !== this.config.jwt.issuer
        || aud !== this.config.jwt.audience
        || !isTimestamp(iat)
        || !isTimestamp(exp)
      ) {
        throw invalidToken();
      }

      if (
        iat > now
        || (!allowExpiredForLogout && exp <= now)
        || (
          allowExpiredForLogout
          && now - iat >= 30 * 24 * 60 * 60
        )
        || exp <= iat
        || exp - iat >
          this.config.jwt.accessTokenTtlSeconds
      ) {
        throw invalidToken();
      }

      return Object.freeze({
        userId: sub,
        sessionId: sid,
        tokenId: jti,
        issuedAt: iat,
        expiresAt: exp,
      });
    } catch {
      throw invalidToken();
    }
  }
}

import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  VerifiedAccessToken,
} from '../jwt/access-token.service.js';

import {
  SessionLookupService,
} from '../session/session-lookup.service.js';

import type {
  ActiveSessionMetadata,
} from '../session/session-lookup.service.js';

type AuthenticationRequest = Pick<
  Request,
  'headers' | 'rawHeaders'
>;

export type AuthenticatedSession = Readonly<{
  identity: VerifiedAccessToken;
  session: ActiveSessionMetadata;
}>;

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

function readBearerToken(
  request: AuthenticationRequest,
): string {
  if (!request || !request.headers) {
    throw invalidCredentials();
  }

  const authorization: unknown =
    request.headers.authorization;

  if (
    typeof authorization !== 'string'
    || authorization.length > 4103
  ) {
    throw invalidCredentials();
  }

  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i
    .exec(authorization);

  if (!match || match[0] !== authorization) {
    throw invalidCredentials();
  }

  const rawHeaders: unknown = request.rawHeaders;

  if (
    !Array.isArray(rawHeaders)
    || rawHeaders.length % 2 !== 0
  ) {
    throw invalidCredentials();
  }

  let authorizationCount = 0;

  for (
    let index = 0;
    index < rawHeaders.length;
    index += 2
  ) {
    const name: unknown = rawHeaders[index];
    const value: unknown = rawHeaders[index + 1];

    if (
      typeof name !== 'string'
      || typeof value !== 'string'
    ) {
      throw invalidCredentials();
    }

    if (name.toLowerCase() !== 'authorization') {
      continue;
    }

    authorizationCount += 1;

    if (value !== authorization) {
      throw invalidCredentials();
    }
  }

  if (authorizationCount !== 1) {
    throw invalidCredentials();
  }

  return match[1]!;
}

/**
 * An absent Authorization header permits initial restoration.
 * Any supplied evidence must pass strict Bearer parsing.
 */
export function readOptionalRefreshEvidence(
  request: AuthenticationRequest,
): string | null {
  if (!request || !request.headers) {
    throw invalidCredentials();
  }

  const rawHeaders: unknown = request.rawHeaders;

  if (
    !Array.isArray(rawHeaders)
    || rawHeaders.length % 2 !== 0
  ) {
    throw invalidCredentials();
  }

  let authorizationCount = 0;

  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name: unknown = rawHeaders[index];
    const value: unknown = rawHeaders[index + 1];

    if (
      typeof name !== 'string'
      || typeof value !== 'string'
    ) {
      throw invalidCredentials();
    }

    if (name.toLowerCase() === 'authorization') {
      authorizationCount += 1;
    }
  }

  if (
    authorizationCount === 0
    && request.headers.authorization === undefined
  ) {
    return null;
  }

  return readBearerToken(request);
}

@Injectable()
export class AuthenticatedSessionService {
  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly sessions: SessionLookupService,
  ) {}

  /**
   * Verify signed credentials without granting access
   * to protected resources.
   *
   * Intended for idempotent current-session revocation.
   * Protected endpoints must use requireActiveSession.
   */
  async verifyAccessIdentity(
    request: AuthenticationRequest,
  ): Promise<VerifiedAccessToken> {
    const token = readBearerToken(request);

    try {
      return await this.accessTokens.verify(token);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }
  }

  /**
   * Restricted signed identity verification for logout only.
   *
   * The caller must authorize the current refresh credential
   * transactionally against the same user and session.
   * Never use this method for protected resource access.
   */
  async verifyRestrictedLogoutIdentity(
    request: AuthenticationRequest,
  ): Promise<VerifiedAccessToken> {
    const token = readBearerToken(request);

    try {
      const identity = await this.accessTokens.verifyForLogout(token);

      // Restricted logout is exclusively an expired-token fallback.
      const now = Math.floor(Date.now() / 1000);

      if (!Number.isSafeInteger(now) || now <= 0) {
        throw unavailable();
      }

      if (
        !Number.isSafeInteger(identity.expiresAt) ||
        identity.expiresAt <= 0
      ) {
        throw unavailable();
      }

      if (identity.expiresAt > now) {
        throw invalidCredentials();
      }

      return identity;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }
  }

  /**
   * Verify both the access token and current database
   * session state. This does not grant auction roles.
   */
  async requireActiveSession(
    request: AuthenticationRequest,
  ): Promise<AuthenticatedSession> {
    const identity =
      await this.verifyAccessIdentity(request);

    try {
      const session =
        await this.sessions.findActiveSession(
          identity.userId,
          identity.sessionId,
        );

      if (
        !session
        || session.userId !== identity.userId.toLowerCase()
        || session.sessionId !== identity.sessionId.toLowerCase()
      ) {
        throw unavailable();
      }

      return Object.freeze({
        identity,
        session,
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }
  }
}

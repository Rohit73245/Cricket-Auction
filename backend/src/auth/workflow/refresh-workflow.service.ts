import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  SessionRotationService,
} from '../session/session-rotation.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  CreatedSessionCredentials,
} from '../session/session-creation.service.js';

/**
 * Sensitive internal credentials.
 * Never serialize this result directly into an HTTP response.
 * The refresh token must only cross the approved cookie boundary.
 */
export type InternalRefreshResult = Readonly<{
  userId: string;
  sessionId: string;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  sessionCreatedAt: string;
  sessionExpiresAt: string;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class RefreshWorkflowService {
  constructor(
    private readonly rotations: SessionRotationService,
    private readonly revocations: SessionRevocationService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  /**
   * Rotate an existing session and issue a fresh access token.
   *
   * Rotation owns token validation, transactional locking,
   * replay detection, rate limiting and absolute expiry.
   * No auction permissions are granted by this workflow.
   */
  async refresh(
    presentedToken: unknown,
  ): Promise<InternalRefreshResult> {
    return this.executeRefresh(
      () => this.rotations.rotate(presentedToken),
    );
  }

  /**
   * Refresh an established session using signed identity evidence.
   *
   * Expired access tokens identify the expected session only.
   * They never authorize protected resource access.
   *
   * Invalid evidence must never fall back to unbound rotation.
   */
  async refreshBound(
    presentedToken: unknown,
    signedEvidence: unknown,
  ): Promise<InternalRefreshResult> {
    if (typeof signedEvidence !== 'string') {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    let identity: Awaited<
      ReturnType<AccessTokenService['verifyForRefresh']>
    >;

    try {
      identity = await this.accessTokens.verifyForRefresh(
        signedEvidence,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new UnauthorizedException(
          'Invalid authentication credentials.',
        );
      }

      throw unavailable();
    }

    return this.executeRefresh(
      () => this.rotations.rotateBound(
        presentedToken,
        identity.userId,
        identity.sessionId,
      ),
    );
  }

  private async executeRefresh(
    rotate: () => Promise<CreatedSessionCredentials>,
  ): Promise<InternalRefreshResult> {
    let session: CreatedSessionCredentials;

    try {
      session = await rotate();
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new UnauthorizedException(
          'Invalid authentication credentials.',
        );
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Refresh request already processed.',
        );
      }

      if (
        error instanceof HttpException
        && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
      ) {
        throw new HttpException(
          'Too many authentication requests. Please try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      throw unavailable();
    }

    // Rotation has committed before credentials reach this point.
    try {
      const issued = await this.accessTokens.issue({
        userId: session.userId,
        sessionId: session.sessionId,
      });

      return Object.freeze({
        userId: session.userId,
        sessionId: session.sessionId,
        accessToken: issued.accessToken,
        tokenType: issued.tokenType,
        expiresIn: issued.expiresIn,
        refreshToken: session.refreshToken,
        sessionCreatedAt: session.createdAt,
        sessionExpiresAt: session.expiresAt,
      });
    } catch {
      // Rotation cannot be rolled back after commit.
      // Compensate only the affected session.
      try {
        await this.revocations.revokeSession(
          session.userId,
          session.sessionId,
        );
      } catch {
        // Never expose credentials or compensation errors.
        // The rotated session may remain until expiry.
      }

      throw unavailable();
    }
  }
}

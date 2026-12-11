import {
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  GoogleCredentialVerificationService,
} from '../google/google-credential-verification.service.js';

import {
  GoogleChallengePreflightService,
} from '../google/google-challenge-preflight.service.js';

import {
  GoogleChallengeConsumptionService,
} from '../google/google-challenge-consumption.service.js';

import {
  GoogleIdentityResolutionService,
} from '../google/google-identity-resolution.service.js';

import {
  GoogleEnrollmentIssuanceService,
  type IssuedGoogleEnrollment,
} from '../google/google-enrollment-issuance.service.js';

import {
  isValidGoogleNonce,
  isValidGoogleSubject,
} from '../google/google-credential.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  SessionCreationService,
  type CreatedSessionCredentials,
} from '../session/session-creation.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  InternalLoginResult,
} from './login-workflow.service.js';

/**
 * Sensitive internal result.
 *
 * Neither session refresh credentials nor enrollment browser
 * bindings may be serialized directly into HTTP responses.
 */
export type InternalGoogleAuthenticationResult =
  | Readonly<{
      status: 'AUTHENTICATED';
      session: InternalLoginResult;
    }>
  | Readonly<{
      status: 'REGISTRATION_REQUIRED';
      enrollment: IssuedGoogleEnrollment;
    }>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

@Injectable()
export class GoogleAuthenticationWorkflowService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
    private readonly preflight: GoogleChallengePreflightService,
    private readonly credentials: GoogleCredentialVerificationService,
    private readonly consumption: GoogleChallengeConsumptionService,
    private readonly identities: GoogleIdentityResolutionService,
    private readonly enrollments: GoogleEnrollmentIssuanceService,
    private readonly sessions: SessionCreationService,
    private readonly revocations: SessionRevocationService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  /**
   * Internal workflow only.
   *
   * The HTTP boundary must enforce origin, rate limits,
   * strict request validation and browser-binding cookies.
   *
   * A consumed challenge is never restored or automatically
   * retried, even if a subsequent operation fails.
   */
  async authenticate(
    credential: unknown,
    nonce: unknown,
    browserBinding: unknown,
  ): Promise<InternalGoogleAuthenticationResult> {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    if (
      typeof credential !== 'string' ||
      credential.length === 0 ||
      credential.length > 8192 ||
      !isValidGoogleNonce(nonce) ||
      !isValidGoogleNonce(browserBinding) ||
      nonce === browserBinding
    ) {
      throw invalidCredentials();
    }

    let identity;

    try {
      const preflight = await this.preflight.validate(
        nonce,
        browserBinding,
      );

      if (preflight?.valid !== true) {
        throw unavailable();
      }

      identity = await this.credentials.verify(
        credential,
        nonce,
      );

      if (
        !identity ||
        !isValidGoogleSubject(identity.subject)
      ) {
        throw unavailable();
      }

      const consumed = await this.consumption.consume(
        nonce,
        browserBinding,
      );

      if (consumed?.consumed !== true) {
        throw unavailable();
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }

    let resolution;

    try {
      resolution = await this.identities.resolve(
        identity.subject,
        identity.email,
      );
    } catch {
      throw unavailable();
    }

    if (resolution?.status === 'EMAIL_CONFLICT') {
      throw new ConflictException(
        'Unable to authenticate with this Google account.',
      );
    }

    if (resolution?.status === 'REGISTRATION_REQUIRED') {
      try {
        const enrollment = await this.enrollments.issue(identity);

        return Object.freeze({
          status: 'REGISTRATION_REQUIRED' as const,
          enrollment,
        });
      } catch {
        throw unavailable();
      }
    }

    if (
      resolution?.status !== 'EXISTING_IDENTITY' ||
      !isValidUserId(resolution.userId)
    ) {
      throw unavailable();
    }

    let session: CreatedSessionCredentials;

    try {
      session = await this.sessions.createForVerifiedGoogle(
        resolution.userId,
        identity.subject,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }

    try {
      const issued = await this.accessTokens.issue({
        userId: session.userId,
        sessionId: session.sessionId,
      });

      const result: InternalLoginResult = Object.freeze({
        userId: session.userId,
        sessionId: session.sessionId,
        accessToken: issued.accessToken,
        tokenType: issued.tokenType,
        expiresIn: issued.expiresIn,
        refreshToken: session.refreshToken,
        sessionCreatedAt: session.createdAt,
        sessionExpiresAt: session.expiresAt,
      });

      return Object.freeze({
        status: 'AUTHENTICATED' as const,
        session: result,
      });
    } catch {
      // Session creation has committed. Compensation is
      // restricted to the newly created session.
      try {
        await this.revocations.revokeSession(
          session.userId,
          session.sessionId,
        );
      } catch {
        // Never expose credentials or compensation errors.
      }

      throw unavailable();
    }
  }
}

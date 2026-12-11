import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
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
  GoogleEnrollmentCompletionService,
  type CompletedGoogleEnrollment,
} from '../google/google-enrollment-completion.service.js';

import {
  isValidGoogleNonce,
  isValidGoogleSubject,
} from '../google/google-credential.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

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

import {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import type {
  InternalLoginResult,
} from './login-workflow.service.js';

/**
 * Sensitive internal result.
 * Never serialize directly into an HTTP response.
 */
export type InternalGoogleEnrollmentResult = Readonly<{
  account: OwnAccountResponse;
  session: InternalLoginResult;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function invalidEnrollment(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google enrollment.',
  );
}

@Injectable()
export class GoogleEnrollmentWorkflowService {
  private readonly logger = new Logger(
    GoogleEnrollmentWorkflowService.name,
  );

  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
    private readonly completion: GoogleEnrollmentCompletionService,
    private readonly sessions: SessionCreationService,
    private readonly revocations: SessionRevocationService,
    private readonly accessTokens: AccessTokenService,

    @Inject(EmailVerificationDeliveryService)
    private readonly delivery: EmailVerificationDeliveryService,
  ) {}

  /**
   * Complete browser-bound enrollment before issuing credentials.
   *
   * The Google subject is obtained exclusively from the committed
   * enrollment result, never from client input.
   *
   * A committed account is not deleted if session creation fails.
   * The user can authenticate again using a fresh Google challenge.
   */
  async complete(
    token: unknown,
    browserBinding: unknown,
    fullName: unknown,
    username: unknown,
  ): Promise<InternalGoogleEnrollmentResult> {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    if (
      !isValidGoogleNonce(token) ||
      !isValidGoogleNonce(browserBinding) ||
      token === browserBinding
    ) {
      throw invalidEnrollment();
    }

    let completed: CompletedGoogleEnrollment;

    try {
      completed = await this.completion.completeForAuthentication(
        token,
        browserBinding,
        fullName,
        username,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new BadRequestException(
          'Invalid authentication request.',
        );
      }

      if (error instanceof UnauthorizedException) {
        throw invalidEnrollment();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Unable to create account with the supplied details.',
        );
      }

      throw unavailable();
    }

    if (
      !completed ||
      !completed.account ||
      !isValidUserId(completed.account.id) ||
      typeof completed.account.emailVerified !== 'boolean' ||
      !isValidGoogleSubject(completed.verifiedGoogleSubject)
    ) {
      throw unavailable();
    }

    // Enrollment has committed. Local verification delivery
    // is best-effort and must not undo the committed account.
    // Google-authoritative addresses require no local email.
    if (!completed.account.emailVerified) {
      try {
        const delivery = await this.delivery.deliver(
          completed.account.id,
        );

        if (delivery.kind !== 'SENT') {
          this.reportDeliveryFailure();
        }
      } catch {
        this.reportDeliveryFailure();
      }
    }

    let session: CreatedSessionCredentials;

    try {
      session = await this.sessions.createForVerifiedGoogle(
        completed.account.id,
        completed.verifiedGoogleSubject,
      );
    } catch {
      // Enrollment has committed. Never restore its consumed proof
      // or delete the account as compensation.
      throw unavailable();
    }

    try {
      if (
        !session ||
        session.userId !== completed.account.id ||
        !isValidUserId(session.sessionId)
      ) {
        throw unavailable();
      }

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
        account: completed.account,
        session: result,
      });
    } catch {
      // Compensate only the newly created session belonging
      // to the account whose enrollment just committed.
      if (
        session &&
        session.userId === completed.account.id &&
        isValidUserId(session.sessionId)
      ) {
        try {
          await this.revocations.revokeSession(
            session.userId,
            session.sessionId,
          );
        } catch {
          // Never expose credentials or compensation errors.
        }
      }

      throw unavailable();
    }
  }

  private reportDeliveryFailure(): void {
    try {
      this.logger.warn(
        'Google enrollment verification email was not confirmed.',
      );
    } catch {
      // Logging failure must not change committed enrollment.
    }
  }
}

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import type { AuthConfig } from '../../config/auth.config.js';

import {
  GoogleCredentialVerificationService,
  getVerifiedGoogleSubject,
} from '../google/google-credential-verification.service.js';

import {
  CoordinatedGoogleChallengeConsumptionService,
} from '../google/coordinated-google-challenge-consumption.service.js';

import {
  CoordinatedGoogleEnrollmentHandoffService,
} from '../google/coordinated-google-enrollment-handoff.service.js';

import {
  CoordinatedGoogleEnrollmentCompletionService,
} from '../google/coordinated-google-enrollment-completion.service.js';

import {
  GoogleIdentityResolutionService,
} from '../google/google-identity-resolution.service.js';

import {
  isValidGoogleNonce,
} from '../google/google-credential.policy.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import { isValidUserId } from '../account/account-id.policy.js';

import {
  SessionCreationService,
  type CoordinatedGoogleSessionCredentials,
} from '../session/session-creation.service.js';

import { AccessTokenService } from '../jwt/access-token.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  InternalCoordinatedLoginResult,
} from './coordinated-login-workflow.service.js';

import {
  CoordinatedGoogleChallengePreflightService,
} from '../google/coordinated-google-challenge-preflight.service.js';

type EnrollmentHandoff = Awaited<
  ReturnType<CoordinatedGoogleEnrollmentHandoffService['handoff']>
>;

export type InternalCoordinatedGoogleAuthenticationResult =
  | Readonly<{
      status: 'AUTHENTICATED';
      session: InternalCoordinatedLoginResult;
    }>
  | Readonly<{
      status: 'REGISTRATION_REQUIRED';
      enrollment: EnrollmentHandoff;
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

function rethrowAuthenticationError(error: unknown): never {
  if (error instanceof UnauthorizedException) {
    throw invalidCredentials();
  }

  if (error instanceof ConflictException) {
    throw new ConflictException(
      'Authentication operation unavailable',
    );
  }

  throw unavailable();
}

async function issueCommittedSession(
  session: CoordinatedGoogleSessionCredentials,
  accessTokens: AccessTokenService,
): Promise<InternalCoordinatedLoginResult> {
  try {
    const issued = await accessTokens.issue({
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
      refreshCookieSlot: session.refreshCookieSlot,
      refreshGeneration: session.refreshGeneration,
      contextRevision: session.contextRevision,
    });
  } catch {
    // Preserve the committed operation and session.
    // Recovery must use the verified durable binding.
    throw unavailable();
  }
}

/**
 * Internal coordinated authentication only.
 * Sensitive results must never be serialized directly.
 */
@Injectable()
export class CoordinatedGoogleAuthenticationWorkflowService {
  private readonly contextCredentials =
    new BrowserContextCredentialService();

  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
    private readonly credentials: GoogleCredentialVerificationService,
    private readonly consumption:
      CoordinatedGoogleChallengeConsumptionService,
    private readonly preflight:
      CoordinatedGoogleChallengePreflightService,
    private readonly identities: GoogleIdentityResolutionService,
    private readonly handoffs:
      CoordinatedGoogleEnrollmentHandoffService,
    private readonly sessions: SessionCreationService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async authenticate(
    credential: unknown,
    nonce: unknown,
    browserBinding: unknown,
    challengeSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<InternalCoordinatedGoogleAuthenticationResult> {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    if (
      !proof ||
      proof.expectedKind !== 'GOOGLE_LOGIN' ||
      typeof credential !== 'string' ||
      credential.length === 0 ||
      credential.length > 8192 ||
      !isValidGoogleNonce(nonce) ||
      !isValidGoogleNonce(browserBinding) ||
      nonce === browserBinding ||
      !this.contextCredentials.isValidCookieSlot(challengeSlot)
    ) {
      throw invalidCredentials();
    }

    try {
      const preflight = await this.preflight.validate(
        nonce,
        browserBinding,
        challengeSlot,
        proof,
      );

      if (preflight?.valid !== true) {
        throw unavailable();
      }

      const identity = await this.credentials.verify(
        credential,
        nonce,
      );

      const subject = getVerifiedGoogleSubject(identity, nonce);

      if (subject === null || subject !== identity.subject) {
        throw invalidCredentials();
      }

      const consumed = await this.consumption.consume(
        nonce,
        browserBinding,
        challengeSlot,
        proof,
        identity,
      );

      if (consumed?.consumed !== true) {
        throw unavailable();
      }

      // Consumption has committed permanently.
      // Never restore or retry the consumed challenge.
      const resolution = await this.identities.resolve(
        subject,
        identity.email,
      );

      if (resolution?.status === 'EMAIL_CONFLICT') {
        throw new ConflictException(
          'Unable to authenticate with this Google account.',
        );
      }

      if (resolution?.status === 'REGISTRATION_REQUIRED') {
        const enrollment = await this.handoffs.handoff(
          nonce,
          identity,
          proof,
        );

        return Object.freeze({
          status: 'REGISTRATION_REQUIRED' as const,
          enrollment,
        });
      }

      if (
        resolution?.status !== 'EXISTING_IDENTITY' ||
        !isValidUserId(resolution.userId)
      ) {
        throw unavailable();
      }

      const session =
        await this.sessions.createCoordinatedGoogleSession(
          resolution.userId,
          subject,
          proof,
        );

      return Object.freeze({
        status: 'AUTHENTICATED' as const,
        session: await issueCommittedSession(
          session,
          this.accessTokens,
        ),
      });
    } catch (error) {
      rethrowAuthenticationError(error);
    }
  }
}

/**
 * Account completion and session continuation have
 * separate durable transaction boundaries.
 */
@Injectable()
export class CoordinatedGoogleEnrollmentWorkflowService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
    private readonly completion:
      CoordinatedGoogleEnrollmentCompletionService,
    private readonly sessions: SessionCreationService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async complete(
    token: unknown,
    browserBinding: unknown,
    rawFullName: unknown,
    username: unknown,
    enrollmentSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<InternalCoordinatedLoginResult> {
    this.validateOperation(proof);

    try {
      await this.completion.complete(
        token,
        browserBinding,
        rawFullName,
        username,
        enrollmentSlot,
        proof,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new BadRequestException(
          'Invalid authentication request.',
        );
      }

      rethrowAuthenticationError(error);
    }

    // The account is already committed.
    // Session failure must not delete or recreate it.
    return this.continueSession(proof);
  }

  async continueSession(
    proof: OperationFenceProof,
  ): Promise<InternalCoordinatedLoginResult> {
    this.validateOperation(proof);

    try {
      const session =
        await this.sessions.createCoordinatedGoogleEnrollmentSession(
          proof,
        );

      return await issueCommittedSession(
        session,
        this.accessTokens,
      );
    } catch (error) {
      rethrowAuthenticationError(error);
    }
  }

  private validateOperation(proof: OperationFenceProof): void {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    if (!proof || proof.expectedKind !== 'GOOGLE_ENROLLMENT') {
      throw invalidCredentials();
    }
  }
}

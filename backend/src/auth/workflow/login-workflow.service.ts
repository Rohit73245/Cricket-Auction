import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { LoginDto } from '../dto/login.dto.js';

import {
  normalizeLoginIdentifier,
} from '../validation/login-identifier.policy.js';

import {
  isValidPassword,
} from '../validation/account-validation.policy.js';

import {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import type {
  AuthenticationAccountRecord,
} from '../account/account-selection.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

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

/**
 * Sensitive internal result.
 *
 * The refresh token must only be delivered through the
 * approved HTTP cookie boundary.
 * Never serialize this object directly into an HTTP response.
 */
export type InternalLoginResult = Readonly<{
  userId: string;
  sessionId: string;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  sessionCreatedAt: string;
  sessionExpiresAt: string;
}>;

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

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

@Injectable()
export class LoginWorkflowService {
  constructor(
    private readonly accounts: AccountLookupService,
    private readonly passwords: PasswordHashService,
    private readonly dummyPasswords: DummyPasswordVerificationService,
    private readonly sessions: SessionCreationService,
    private readonly revocations: SessionRevocationService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  /**
   * Internal password authentication only.
   *
   * Public activation requires account-level rate limiting
   * and the approved HTTP authentication protections.
   *
   * Successful authentication does not grant auction roles
   * or bypass email-verification requirements.
   */
  async login(input: LoginDto): Promise<InternalLoginResult> {
    if (
      input === null ||
      typeof input !== 'object' ||
      Array.isArray(input)
    ) {
      throw invalidRequest();
    }

    const { identifier, password } = input;

    if (
      normalizeLoginIdentifier(identifier) === null ||
      !isValidPassword(password)
    ) {
      throw invalidRequest();
    }

    let account: AuthenticationAccountRecord | null;

    try {
      account = await this.accounts.findForAuthentication(
        identifier,
      );
    } catch {
      throw unavailable();
    }

    const passwordHash = account?.passwordHash;

    if (
      account === null ||
      typeof passwordHash !== 'string' ||
      !isSupportedPasswordHash(passwordHash)
    ) {
      try {
        await this.dummyPasswords.verify(password);
      } catch {
        throw unavailable();
      }

      throw invalidCredentials();
    }

    const userId = account.id;

    if (!isValidUserId(userId)) {
      throw unavailable();
    }

    let verified: boolean;

    try {
      verified = await this.passwords.verifyPassword(
        password,
        passwordHash,
      );
    } catch {
      throw unavailable();
    }

    if (verified !== true) {
      throw invalidCredentials();
    }

    let session: CreatedSessionCredentials;

    try {
      session = await this.sessions.createForVerifiedPassword(
        userId,
        passwordHash,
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
      // Session creation has already committed.
      // Compensation is limited to the newly created session.
      try {
        await this.revocations.revokeSession(
          session.userId,
          session.sessionId,
        );
      } catch {
        // Never expose credentials or compensation errors.
        // A failed revocation may leave an undisclosed session
        // until expiry. This is not a transactional rollback.
      }

      throw unavailable();
    }
  }
}

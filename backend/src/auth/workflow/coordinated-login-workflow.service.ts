import {
  BadRequestException,
  ConflictException,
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
  type CoordinatedPasswordSessionCredentials,
} from '../session/session-creation.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import {
  AccountLoginReservationService,
  type AccountLoginReservationResult,
} from '../rate-limit/account-login-reservation.service.js';

import {
  getLoginReservationExpiry,
} from '../rate-limit/account-login-rate-limit.policy.js';

import {
  AccountLoginFailureService,
} from '../rate-limit/account-login-failure.service.js';

import {
  AccountLoginReleaseService,
} from '../rate-limit/account-login-release.service.js';

/**
 * Sensitive internal result.
 *
 * The refresh token must only be delivered through the
 * approved HTTP cookie boundary.
 * Never serialize this object directly into an HTTP response.
 */
export type InternalCoordinatedLoginResult = Readonly<{
  userId: string;
  sessionId: string;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  sessionCreatedAt: string;
  sessionExpiresAt: string;
  refreshCookieSlot: string;
  refreshGeneration: bigint;
  contextRevision: bigint;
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

/**
 * Validate and snapshot the internal reservation response.
 * Never use the application clock for reservation expiry.
 */
function validateReservationResponse(
  value: unknown,
  userId: string,
): AccountLoginReservationResult {
  try {
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      throw unavailable();
    }

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw unavailable();
    }

    function readOwnValue(key: string): unknown {
      const descriptor =
        Object.getOwnPropertyDescriptor(value, key);

      if (
        descriptor === undefined ||
        !Object.prototype.hasOwnProperty.call(
          descriptor,
          'value',
        )
      ) {
        throw unavailable();
      }

      return descriptor.value;
    }

    const status = readOwnValue('status');

    if (status === 'BLOCKED') {
      return Object.freeze({ status } as const);
    }

    if (status === 'ACCOUNT_NOT_FOUND') {
      return Object.freeze({ status } as const);
    }

    if (status !== 'RESERVED') {
      throw unavailable();
    }

    const reservationId = readOwnValue('reservationId');
    const reservedUserId = readOwnValue('userId');
    const createdAt = readOwnValue('createdAt');
    const expiresAt = readOwnValue('expiresAt');

    if (
      !isValidUserId(reservationId) ||
      reservationId !== reservationId.toLowerCase() ||
      reservedUserId !== userId.toLowerCase() ||
      typeof createdAt !== 'string' ||
      typeof expiresAt !== 'string'
    ) {
      throw unavailable();
    }

    const created = new Date(createdAt);
    const expires = new Date(expiresAt);

    if (
      !Number.isSafeInteger(created.getTime()) ||
      !Number.isSafeInteger(expires.getTime()) ||
      created.toISOString() !== createdAt ||
      expires.toISOString() !== expiresAt ||
      getLoginReservationExpiry(created).getTime() !==
        expires.getTime()
    ) {
      throw unavailable();
    }

    return Object.freeze({
      status,
      reservationId,
      userId: reservedUserId,
      createdAt,
      expiresAt,
    } as const);
  } catch {
    throw unavailable();
  }
}

@Injectable()
export class CoordinatedLoginWorkflowService {
  constructor(
    private readonly accounts: AccountLookupService,
    private readonly passwords: PasswordHashService,
    private readonly dummyPasswords: DummyPasswordVerificationService,
    private readonly sessions: SessionCreationService,
    private readonly accessTokens: AccessTokenService,
    private readonly reservations: AccountLoginReservationService,
    private readonly failures: AccountLoginFailureService,
    private readonly releases: AccountLoginReleaseService,
  ) {}

  /**
   * Internal password authentication only.
   *
   * Account-level reservation protection is mandatory.
   * Public activation still requires the approved HTTP
   * authentication protections and integration verification.
   *
   * Successful authentication does not grant auction roles
   * or bypass email-verification requirements.
   */
  async login(
    input: LoginDto,
    proof: OperationFenceProof,
  ): Promise<InternalCoordinatedLoginResult> {
    if (!proof || proof.expectedKind !== 'EMAIL_LOGIN') {
      throw invalidCredentials();
    }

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

    let reservation: AccountLoginReservationResult;

    try {
      const response: unknown =
        await this.reservations.reserve(userId);

      reservation = validateReservationResponse(
        response,
        userId,
      );
    } catch {
      throw unavailable();
    }

    if (reservation.status === 'ACCOUNT_NOT_FOUND') {
      try {
        await this.dummyPasswords.verify(password);
      } catch {
        throw unavailable();
      }

      throw invalidCredentials();
    }

    if (reservation.status === 'BLOCKED') {
      throw invalidCredentials();
    }

    if (
      reservation.status !== 'RESERVED' ||
      !isValidUserId(reservation.reservationId) ||
      reservation.userId !== userId.toLowerCase()
    ) {
      throw unavailable();
    }

    const reservationId = reservation.reservationId;

    let verified: boolean;

    try {
      verified = await this.passwords.verifyPassword(
        password,
        passwordHash,
      );
    } catch {
      await this.releaseAfterFailure(userId, reservationId);
      throw unavailable();
    }

    if (verified !== true) {
      try {
        const failure = await this.failures.recordFailure(
          userId,
          reservationId,
        );

        switch (failure.status) {
          case 'RECORDED':
          case 'ALREADY_RECORDED':
          case 'RESERVATION_NOT_FOUND':
          case 'RESERVATION_EXPIRED':
            break;

          default:
            throw unavailable();
        }
      } catch {
        await this.releaseAfterFailure(userId, reservationId);
        throw unavailable();
      }

      throw invalidCredentials();
    }

    let session: CoordinatedPasswordSessionCredentials;

    try {
      session = await this.sessions
        .createCoordinatedPasswordSession(
          userId,
          passwordHash,
          reservationId,
          proof,
        );
    } catch (error) {
      await this.releaseAfterFailure(userId, reservationId);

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
        refreshCookieSlot: session.refreshCookieSlot,
        refreshGeneration: session.refreshGeneration,
        contextRevision: session.contextRevision,
      });
    } catch {
      // Session creation and its coordinated outcome
      // have already committed atomically.
      // Preserve durable recovery evidence.
      // Never independently revoke or replace this session.
      // No credentials are returned after issuance failure.
      throw unavailable();
    }
  }

  /**
   * Best-effort cleanup of a reservation after an unsuccessful
   * infrastructure or session-finalization operation.
   *
   * The release service never deletes recorded failures.
   * If cleanup fails, reservation expiry remains the fallback.
   */
  private async releaseAfterFailure(
    userId: string,
    reservationId: string,
  ): Promise<void> {
    try {
      await this.releases.releaseReservation(
        userId,
        reservationId,
      );
    } catch {
      // Do not expose cleanup errors or issue credentials.
      // An unreleased reservation becomes inactive at expiry.
    }
  }
}

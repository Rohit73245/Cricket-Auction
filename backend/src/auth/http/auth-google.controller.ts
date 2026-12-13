import {
  BadRequestException,
  ConflictException,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import type {
  GoogleAuthenticationDto,
} from '../dto/google-auth.dto.js';

import type {
  LoginHttpResponse,
} from './auth.controller.js';

import {
  AuthBody,
} from '../validation/auth-body.decorator.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  GoogleAuthenticationWorkflowService,
  type InternalGoogleAuthenticationResult,
} from '../workflow/google-authentication-workflow.service.js';

import {
  GoogleChallengeCookieService,
} from '../google/google-challenge-cookie.service.js';

import {
  GoogleEnrollmentCookieService,
} from '../google/google-enrollment-cookie.service.js';

import {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  isValidGoogleNonce,
} from '../google/google-credential.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import { isCanonicalRefreshToken } from '../session/refresh-token.policy.js';

import { normalizeFullName } from '../validation/account-validation.policy.js';

export type GoogleAuthenticationHttpResponse =
  | Readonly<
      LoginHttpResponse & {
        status: 'AUTHENTICATED';
      }
    >
  | Readonly<{
      status: 'REGISTRATION_REQUIRED';
      token: string;
      expiresAt: string;
      fullName: string | null;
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

function isCanonicalDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const date = new Date(value);

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString() === value
  );
}

function validateRequest(request: Request): void {
  const query: unknown = request.query;

  if (
    query === null ||
    typeof query !== 'object' ||
    Array.isArray(query) ||
    (
      Object.getPrototypeOf(query) !== Object.prototype &&
      Object.getPrototypeOf(query) !== null
    ) ||
    Reflect.ownKeys(query).length !== 0 ||
    request.headers.authorization !== undefined
  ) {
    throw new BadRequestException(
      'Invalid authentication request.',
    );
  }
}

/**
 * Exchanges a verified, browser-bound Google challenge
 * for an existing-account session or an enrollment proof.
 *
 * Never exposes refresh credentials or browser bindings
 * through the JSON response.
 *
 * Production activation is handled separately.
 */
@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthGoogleController {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,

    @Inject(GoogleAuthenticationWorkflowService)
    private readonly workflow: GoogleAuthenticationWorkflowService,

    @Inject(GoogleChallengeCookieService)
    private readonly challengeCookies: GoogleChallengeCookieService,

    @Inject(GoogleEnrollmentCookieService)
    private readonly enrollmentCookies: GoogleEnrollmentCookieService,

    @Inject(RefreshCookieService)
    private readonly refreshCookies: RefreshCookieService,

    @Inject(SessionRevocationService)
    private readonly revocations: SessionRevocationService,
  ) {}

  @Post('google/login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('googleAuthentication')
  async authenticate(
    @AuthBody('GOOGLE_AUTHENTICATION')
    body: GoogleAuthenticationDto,

    @Req() request: Request,

    @Res({ passthrough: true })
    response: Response,
  ): Promise<GoogleAuthenticationHttpResponse> {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    validateRequest(request);

    let browserBinding: string | null;

    try {
      browserBinding = this.challengeCookies.read(request);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }

    if (
      !isValidGoogleNonce(browserBinding) ||
      browserBinding === body.nonce
    ) {
      throw invalidCredentials();
    }

    // Snapshot headers before any committed workflow mutation.
    let previousCookieHeader:
      string | number | string[] | undefined;

    try {
      const existing = response.getHeader('Set-Cookie');

      previousCookieHeader = Array.isArray(existing)
        ? [...existing]
        : existing;
    } catch {
      throw unavailable();
    }

    let result: InternalGoogleAuthenticationResult;

    try {
      result = await this.workflow.authenticate(
        body.credential,
        body.nonce,
        browserBinding,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Unable to authenticate with this Google account.',
        );
      }

      throw unavailable();
    }

    try {
      if (result?.status === 'AUTHENTICATED') {
        const session = result.session;

        if (
          !session ||
          !isValidUserId(session.userId) ||
          !isValidUserId(session.sessionId) ||
          typeof session.accessToken !== 'string' ||
          session.accessToken.length === 0 ||
          session.tokenType !== 'Bearer' ||
          !Number.isSafeInteger(session.expiresIn) ||
          session.expiresIn <= 0 ||
          !isCanonicalRefreshToken(session.refreshToken) ||
          !isCanonicalDate(session.sessionExpiresAt)
        ) {
          throw unavailable();
        }

        const publicResponse: GoogleAuthenticationHttpResponse =
          Object.freeze({
            status: 'AUTHENTICATED' as const,
            userId: session.userId,
            accessToken: session.accessToken,
            tokenType: session.tokenType,
            expiresIn: session.expiresIn,
          });

        this.refreshCookies.set(
          response,
          session.refreshToken,
          new Date(session.sessionExpiresAt),
        );

        return publicResponse;
      }

      if (result?.status === 'REGISTRATION_REQUIRED') {
        const enrollment = result.enrollment;

        if (
          !enrollment ||
          !isValidGoogleNonce(enrollment.token) ||
          !isValidGoogleNonce(enrollment.browserBinding) ||
          enrollment.token === enrollment.browserBinding ||
          !isCanonicalDate(enrollment.expiresAt) ||
          (
            enrollment.fullName !== null &&
            (
              typeof enrollment.fullName !== 'string' ||
              normalizeFullName(enrollment.fullName) !==
                enrollment.fullName
            )
          )
        ) {
          throw unavailable();
        }

        const publicResponse: GoogleAuthenticationHttpResponse =
          Object.freeze({
            status: 'REGISTRATION_REQUIRED' as const,
            token: enrollment.token,
            expiresAt: enrollment.expiresAt,
            fullName: enrollment.fullName,
          });

        this.enrollmentCookies.set(
          response,
          enrollment.browserBinding,
          enrollment.timing,
        );

        return publicResponse;
      }

      throw unavailable();
    } catch {
      // Restore unrelated cookies after partial issuance.
      try {
        if (previousCookieHeader === undefined) {
          response.removeHeader('Set-Cookie');
        } else {
          response.setHeader(
            'Set-Cookie',
            previousCookieHeader,
          );
        }
      } catch {
        // Continue to best-effort session compensation.
      }

      if (
        result?.status === 'AUTHENTICATED' &&
        result.session &&
        isValidUserId(result.session.userId) &&
        isValidUserId(result.session.sessionId)
      ) {
        try {
          await this.revocations.revokeSession(
            result.session.userId,
            result.session.sessionId,
          );
        } catch {
          // Never expose credentials or compensation errors.
        }
      }

      // Undisclosed enrollment proofs expire naturally.
      // Never restore a consumed challenge.
      throw unavailable();
    }
  }
}

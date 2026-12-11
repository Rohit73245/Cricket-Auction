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
  GoogleEnrollmentDto,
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
  GoogleEnrollmentWorkflowService,
  type InternalGoogleEnrollmentResult,
} from '../workflow/google-enrollment-workflow.service.js';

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
  isCanonicalRefreshToken,
} from '../session/refresh-token.policy.js';

import {
  isValidGoogleNonce,
} from '../google/google-credential.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

export type GoogleEnrollmentHttpResponse = Readonly<
  LoginHttpResponse & {
    status: 'AUTHENTICATED';
    account: InternalGoogleEnrollmentResult['account'];
  }
>;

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

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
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
    throw invalidRequest();
  }
}

/**
 * Completes a verified browser-bound Google enrollment.
 *
 * Account creation is committed by the workflow.
 * Cookie delivery failure compensates only the new session.
 * The committed account and consumed proof are preserved.
 */
@Controller('auth/google')
@UseGuards(AuthOriginGuard)
export class AuthGoogleEnrollmentController {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,

    @Inject(GoogleEnrollmentWorkflowService)
    private readonly workflow: GoogleEnrollmentWorkflowService,

    @Inject(GoogleEnrollmentCookieService)
    private readonly enrollmentCookies: GoogleEnrollmentCookieService,

    @Inject(RefreshCookieService)
    private readonly refreshCookies: RefreshCookieService,

    @Inject(SessionRevocationService)
    private readonly revocations: SessionRevocationService,
  ) {}

  @Post('enrollment')
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('googleAuthentication')
  async complete(
    @AuthBody('GOOGLE_ENROLLMENT')
    body: GoogleEnrollmentDto,

    @Req() request: Request,

    @Res({ passthrough: true })
    response: Response,
  ): Promise<GoogleEnrollmentHttpResponse> {
    if (!this.config.google?.clientId) {
      throw unavailable();
    }

    validateRequest(request);

    let browserBinding: string | null;

    try {
      browserBinding = this.enrollmentCookies.read(request);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidEnrollment();
      }

      throw unavailable();
    }

    if (
      !isValidGoogleNonce(browserBinding) ||
      browserBinding === body.token
    ) {
      throw invalidEnrollment();
    }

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

    let result: InternalGoogleEnrollmentResult;

    try {
      result = await this.workflow.complete(
        body.token,
        browserBinding,
        body.fullName,
        body.username,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw invalidRequest();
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

    try {
      const account = result?.account;
      const session = result?.session;

      if (
        !account ||
        !session ||
        !isValidUserId(account.id) ||
        !isValidUserId(session.userId) ||
        account.id !== session.userId ||
        !isValidUserId(session.sessionId) ||
        typeof account.fullName !== 'string' ||
        account.fullName.length === 0 ||
        typeof account.username !== 'string' ||
        account.username.length === 0 ||
        typeof account.email !== 'string' ||
        account.email.length === 0 ||
        typeof account.emailVerified !== 'boolean' ||
        !isCanonicalDate(account.createdAt) ||
        !isCanonicalDate(account.updatedAt) ||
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

      // Explicit allowlist prevents internal account fields
      // from being exposed through future workflow changes.
      const publicAccount = Object.freeze({
        id: account.id,
        fullName: account.fullName,
        username: account.username,
        email: account.email,
        emailVerified: account.emailVerified,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      });

      const publicResponse: GoogleEnrollmentHttpResponse =
        Object.freeze({
          status: 'AUTHENTICATED' as const,
          account: publicAccount,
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
    } catch {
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

      const account = result?.account;
      const session = result?.session;

      if (
        account &&
        session &&
        isValidUserId(account.id) &&
        isValidUserId(session.userId) &&
        account.id === session.userId &&
        isValidUserId(session.sessionId)
      ) {
        try {
          await this.revocations.revokeSession(
            session.userId,
            session.sessionId,
          );
        } catch {
          // Never expose internal compensation errors.
        }
      }

      // Never delete a committed account.
      // Never restore a consumed enrollment proof.
      // Avoid stale cookie-clearing responses.
      throw unavailable();
    }
  }
}

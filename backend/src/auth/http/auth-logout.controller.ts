import {
  BadRequestException,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import type {
  Request,
  Response,
} from 'express';

import {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  SessionCookieOwnershipService,
} from '../session/session-cookie-ownership.service.js';

import {
  UnauthorizedException as CookieUnauthorizedException,
} from '@nestjs/common';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

function validateRequest(request: Request): void {
  const body: unknown = request.body;

  const emptyBody =
    body === undefined
    || (
      body !== null
      && typeof body === 'object'
      && !Array.isArray(body)
      && (
        Object.getPrototypeOf(body) === Object.prototype
        || Object.getPrototypeOf(body) === null
      )
      && Reflect.ownKeys(body).length === 0
    );

  const contentLength =
    request.headers['content-length'];

  if (
    !emptyBody
    || Reflect.ownKeys(request.query).length !== 0
    || request.headers['transfer-encoding'] !== undefined
    || (
      contentLength !== undefined
      && contentLength !== '0'
    )
  ) {
    throw new BadRequestException(
      'Logout requests must not contain a body or query parameters.',
    );
  }
}

@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthLogoutController {
  constructor(
    private readonly authentication: AuthenticatedSessionService,
    private readonly revocations: SessionRevocationService,
    private readonly cookies: RefreshCookieService,
    private readonly ownership: SessionCookieOwnershipService,
  ) {}

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    validateRequest(request);

    // Verify signed identity even if the session has
    // already been revoked. This grants no resource access.
    const identity =
      await this.authentication.verifyAccessIdentity(
        request,
      );

    // Classify only the cookie presented by this request.
    // Malformed or unrelated cookies must not be cleared.
    let presentedToken: string | null = null;

    try {
      presentedToken = this.cookies.read(request);
    } catch (error) {
      if (!(error instanceof CookieUnauthorizedException)) {
        throw unavailable();
      }
    }

    let clearOwnedCookie: boolean;

    try {
      clearOwnedCookie =
        await this.ownership.belongsToSession(
          presentedToken,
          identity.userId,
          identity.sessionId,
        );
    } catch {
      throw unavailable();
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

    // Revoke only the session bound to the signed token.
    try {
      await this.revocations.revokeSession(
        identity.userId,
        identity.sessionId,
      );
    } catch {
      throw unavailable();
    }

    // Database revocation must complete before cookie clearing.
    try {
      if (clearOwnedCookie) {
        this.cookies.clear(response);
      }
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
        // Never disclose internal response failures.
      }

      // The session remains revoked even if clearing fails.
      throw unavailable();
    }
  }
}

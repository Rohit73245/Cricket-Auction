import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  GoogleChallengeIssuanceService,
} from '../google/google-challenge-issuance.service.js';

import {
  GoogleChallengeCookieService,
} from '../google/google-challenge-cookie.service.js';

import {
  isValidGoogleNonce,
} from '../google/google-credential.policy.js';

export type GoogleChallengeHttpResponse = Readonly<{
  nonce: string;
  expiresAt: string;
}>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

function isEmptyJsonObject(value: unknown): boolean {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === 0
  );
}

/**
 * Issues a short-lived browser-bound Google challenge.
 *
 * No account or session is created here.
 * The browser binding must never appear in the JSON response.
 *
 * Production activation is handled separately.
 */
@Controller('auth/google')
@UseGuards(AuthOriginGuard)
export class AuthGoogleChallengeController {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,

    @Inject(GoogleChallengeIssuanceService)
    private readonly challenges: GoogleChallengeIssuanceService,

    @Inject(GoogleChallengeCookieService)
    private readonly cookies: GoogleChallengeCookieService,
  ) {}

  @Post('challenge')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('googleAuthentication')
  async issue(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<GoogleChallengeHttpResponse> {
    if (
      !isEmptyJsonObject(body) ||
      !isEmptyJsonObject(request.query) ||
      request.headers.authorization !== undefined
    ) {
      throw invalidRequest();
    }

    if (!this.config.google?.clientId) {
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

    try {
      const issued = await this.challenges.issue();

      if (
        !issued ||
        !isValidGoogleNonce(issued.nonce) ||
        !isValidGoogleNonce(issued.browserBinding) ||
        issued.nonce === issued.browserBinding ||
        typeof issued.expiresAt !== 'string'
      ) {
        throw unavailable();
      }

      const expiry = new Date(issued.expiresAt);

      if (
        !Number.isFinite(expiry.getTime()) ||
        expiry.toISOString() !== issued.expiresAt
      ) {
        throw unavailable();
      }

      const publicResponse: GoogleChallengeHttpResponse =
        Object.freeze({
          nonce: issued.nonce,
          expiresAt: issued.expiresAt,
        });

      this.cookies.set(
        response,
        issued.browserBinding,
        issued.timing,
      );

      return publicResponse;
    } catch {
      // Preserve unrelated cookies after partial issuance.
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
        // Never expose internal cookie errors.
      }

      // An undisclosed challenge expires naturally.
      // Do not delete unrelated challenges or sessions.
      throw unavailable();
    }
  }
}

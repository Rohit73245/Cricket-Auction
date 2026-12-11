import {
  Inject,
  Injectable,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  CookieOptions,
  Request,
  Response,
} from 'express';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

import {
  googleChallengeCookieMaxAge,
  type GoogleChallengeTiming,
} from './google-challenge-timing.policy.js';

export const GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME =
  'cricket_auction_google_enrollment_binding';

export const GOOGLE_ENROLLMENT_BINDING_COOKIE_PATH =
  '/api/v1/auth/google/enrollment';

function invalidEnrollment(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid or expired Google enrollment.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}

/**
 * Delivers the browser-binding secret separately from
 * the enrollment token and the refresh-token cookie.
 *
 * This service does not authenticate or consume enrollments.
 * The caller owns HTTP header rollback and response handling.
 */
@Injectable()
export class GoogleEnrollmentCookieService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  private options(): CookieOptions {
    const secure = this.config.cookie.secure;

    if (
      typeof secure !== 'boolean' ||
      (this.config.environment === 'production' && !secure)
    ) {
      throw unavailable();
    }

    return {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: GOOGLE_ENROLLMENT_BINDING_COOKIE_PATH,
    };
  }

  set(
    response: Pick<Response, 'cookie'>,
    browserBinding: unknown,
    timing: GoogleChallengeTiming,
  ): void {
    if (!isValidGoogleNonce(browserBinding)) {
      throw unavailable();
    }

    try {
      const options = this.options();
      const maxAge = googleChallengeCookieMaxAge(timing);

      response.cookie(
        GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME,
        browserBinding,
        {
          ...options,
          maxAge,
        },
      );
    } catch {
      throw unavailable();
    }
  }

  read(
    request: Pick<Request, 'cookies' | 'headers'>,
  ): string | null {
    const rawCookie: unknown = request.headers.cookie;

    if (
      rawCookie !== undefined &&
      typeof rawCookie !== 'string'
    ) {
      throw invalidEnrollment();
    }

    let binding: string | null = null;

    if (typeof rawCookie === 'string') {
      for (const entry of rawCookie.split(';')) {
        const candidate = entry.replace(/^[ \t]+/, '');
        const separator = candidate.indexOf('=');

        const name = (
          separator < 0
            ? candidate
            : candidate.slice(0, separator)
        ).trim();

        if (name !== GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME) {
          continue;
        }

        if (
          binding !== null ||
          separator < 0 ||
          candidate.slice(0, separator) !==
            GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME
        ) {
          throw invalidEnrollment();
        }

        const value = candidate.slice(separator + 1);

        if (!isValidGoogleNonce(value)) {
          throw invalidEnrollment();
        }

        binding = value;
      }
    }

    const cookies: unknown = request.cookies;

    const hasParsedCookie =
      cookies !== null &&
      typeof cookies === 'object' &&
      !Array.isArray(cookies) &&
      Object.prototype.hasOwnProperty.call(
        cookies,
        GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME,
      );

    if (binding === null) {
      if (hasParsedCookie) {
        throw invalidEnrollment();
      }

      return null;
    }

    if (!hasParsedCookie) {
      throw invalidEnrollment();
    }

    const parsed = (
      cookies as Record<string, unknown>
    )[GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME];

    if (
      !isValidGoogleNonce(parsed) ||
      parsed !== binding
    ) {
      throw invalidEnrollment();
    }

    return binding;
  }

  clear(
    response: Pick<Response, 'clearCookie'>,
  ): void {
    try {
      response.clearCookie(
        GOOGLE_ENROLLMENT_BINDING_COOKIE_NAME,
        this.options(),
      );
    } catch {
      throw unavailable();
    }
  }
}

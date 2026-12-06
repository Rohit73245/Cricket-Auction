import {
  Inject,
  Injectable,
  UnauthorizedException,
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

export const REFRESH_COOKIE_NAME =
  'cricket_auction_refresh';

export const REFRESH_COOKIE_PATH =
  '/api/v1/auth';

const MAX_REFRESH_TOKEN_LENGTH = 512;

const REFRESH_TOKEN_PATTERN =
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

function isRefreshToken(
  value: unknown,
): value is string {
  return (
    typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_REFRESH_TOKEN_LENGTH
    && REFRESH_TOKEN_PATTERN.test(value)
    && !/\s/.test(value)
  );
}

function invalidRefreshCookie(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid refresh token cookie.',
  );
}

@Injectable()
export class RefreshCookieService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.cookie.secure,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
    };
  }

  set(
    response: Pick<Response, 'cookie'>,
    token: string,
    sessionExpiresAt: Date,
  ): void {
    if (!isRefreshToken(token)) {
      throw new TypeError(
        'Invalid refresh token value.',
      );
    }

    if (
      !(sessionExpiresAt instanceof Date)
      || !Number.isFinite(
        sessionExpiresAt.getTime(),
      )
    ) {
      throw new TypeError(
        'Invalid refresh session expiry.',
      );
    }

    const remainingMs =
      sessionExpiresAt.getTime() - Date.now();

    const configuredMaximumMs =
      this.config.refreshTokenTtlSeconds * 1000;

    const maxAge = Math.floor(
      Math.min(
        remainingMs,
        configuredMaximumMs,
      ) / 1000,
    ) * 1000;

    if (maxAge <= 0) {
      throw new TypeError(
        'Refresh session has expired.',
      );
    }

    response.cookie(
      REFRESH_COOKIE_NAME,
      token,
      {
        ...this.cookieOptions(),
        maxAge,
      },
    );
  }

  read(
    request: Pick<Request, 'cookies' | 'headers'>,
  ): string | null {
    const rawCookie: unknown = request.headers.cookie;

    if (
      rawCookie !== undefined
      && typeof rawCookie !== 'string'
    ) {
      throw invalidRefreshCookie();
    }

    let rawToken: string | null = null;

    if (typeof rawCookie === 'string') {
      for (const entry of rawCookie.split(';')) {
        const candidate = entry.replace(/^[ \t]+/, '');
        const separator = candidate.indexOf('=');

        const name = (
          separator < 0
            ? candidate
            : candidate.slice(0, separator)
        ).trim();

        if (name !== REFRESH_COOKIE_NAME) {
          continue;
        }

        if (
          rawToken !== null
          || separator < 0
          || candidate.slice(0, separator)
            !== REFRESH_COOKIE_NAME
        ) {
          throw invalidRefreshCookie();
        }

        const value = candidate.slice(separator + 1);

        if (!isRefreshToken(value)) {
          throw invalidRefreshCookie();
        }

        rawToken = value;
      }
    }

    const cookies: unknown = request.cookies;

    const hasParsedCookie =
      cookies !== null
      && typeof cookies === 'object'
      && !Array.isArray(cookies)
      && Object.prototype.hasOwnProperty.call(
        cookies,
        REFRESH_COOKIE_NAME,
      );

    if (rawToken === null) {
      if (hasParsedCookie) {
        throw invalidRefreshCookie();
      }

      return null;
    }

    if (!hasParsedCookie) {
      throw invalidRefreshCookie();
    }

    const parsedToken = (
      cookies as Record<string, unknown>
    )[REFRESH_COOKIE_NAME];

    if (
      !isRefreshToken(parsedToken)
      || parsedToken !== rawToken
    ) {
      throw invalidRefreshCookie();
    }

    return rawToken;
  }

  clear(
    response: Pick<Response, 'clearCookie'>,
  ): void {
    response.clearCookie(
      REFRESH_COOKIE_NAME,
      this.cookieOptions(),
    );
  }
}

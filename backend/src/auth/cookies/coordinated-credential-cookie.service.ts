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

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

export type CoordinatedCredentialCookieKind =
  | 'context'
  | 'operation'
  | 'refresh'
  | 'challenge'
  | 'enrollment';

const COOKIE_PATH = '/api/v1/auth';

const PREFIXES = Object.freeze({
  context: 'cricket_auction_context_',
  operation: 'cricket_auction_operation_',
  refresh: 'cricket_auction_refresh_',
  challenge: 'cricket_auction_challenge_',
  enrollment: 'cricket_auction_enrollment_',
});

const DAY_MS = 86400000;

const MAX_LIFETIMES = Object.freeze({
  context: 30 * DAY_MS,
  operation: DAY_MS,
  refresh: 30 * DAY_MS,
  challenge: 300000,
  enrollment: 300000,
});

function invalidCookie(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credential cookie.',
  );
}

@Injectable()
export class CoordinatedCredentialCookieService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  private name(
    kind: CoordinatedCredentialCookieKind,
    slot: unknown,
  ): string {
    if (
      !Object.prototype.hasOwnProperty.call(PREFIXES, kind)
      || !this.credentials.isValidCookieSlot(slot)
    ) {
      throw invalidCookie();
    }

    return PREFIXES[kind] + slot;
  }

  private options(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.cookie.secure,
      sameSite: 'lax',
      path: COOKIE_PATH,
    };
  }

  set(
    response: Pick<Response, 'cookie'>,
    kind: CoordinatedCredentialCookieKind,
    slot: unknown,
    credential: unknown,
    expiresAt: Date,
  ): void {
    const name = this.name(kind, slot);

    if (
      !this.credentials.isValidCredential(credential)
      || !(expiresAt instanceof Date)
      || !Number.isFinite(expiresAt.getTime())
    ) {
      throw new TypeError(
        'Invalid authentication cookie credentials.',
      );
    }

    const remaining = expiresAt.getTime() - Date.now();

    const maxAge = Math.floor(
      Math.min(
        remaining,
        MAX_LIFETIMES[kind],
      ) / 1000,
    ) * 1000;

    if (maxAge <= 0) {
      throw new TypeError(
        'Authentication cookie has expired.',
      );
    }

    response.cookie(name, credential, {
      ...this.options(),
      maxAge,
    });
  }

  setChallengeWithRemainingLifetime(
    response: Pick<Response, 'cookie'>,
    slot: unknown,
    credential: unknown,
    remainingMs: number,
  ): void {
    const name = this.name('challenge', slot);

    if (
      !this.credentials.isValidCredential(credential) ||
      !Number.isFinite(remainingMs) ||
      remainingMs <= 0 ||
      remainingMs > MAX_LIFETIMES.challenge
    ) {
      throw new TypeError('Invalid Google challenge cookie.');
    }

    const maxAge = Math.floor(remainingMs / 1000) * 1000;

    if (maxAge <= 0) {
      throw new TypeError('Google challenge cookie has expired.');
    }

    response.cookie(name, credential, {
      ...this.options(),
      maxAge,
    });
  }

  read(
    request: Pick<Request, 'headers' | 'cookies'>,
    kind: CoordinatedCredentialCookieKind,
    slot: unknown,
  ): string | null {
    const name = this.name(kind, slot);
    const raw: unknown = request.headers.cookie;

    if (
      raw !== undefined
      && typeof raw !== 'string'
    ) {
      throw invalidCookie();
    }

    let credential: string | null = null;

    if (typeof raw === 'string') {
      for (const entry of raw.split(';')) {
        const candidate = entry.replace(/^[ \t]+/, '');
        const separator = candidate.indexOf('=');

        const candidateName = (
          separator < 0
            ? candidate
            : candidate.slice(0, separator)
        ).trim();

        if (candidateName !== name) {
          continue;
        }

        if (
          credential !== null
          || separator < 0
          || candidate.slice(0, separator) !== name
        ) {
          throw invalidCookie();
        }

        const value = candidate.slice(separator + 1);

        if (!this.credentials.isValidCredential(value)) {
          throw invalidCookie();
        }

        credential = value;
      }
    }

    const parsed: unknown = request.cookies;

    const present =
      parsed !== null
      && typeof parsed === 'object'
      && !Array.isArray(parsed)
      && Object.prototype.hasOwnProperty.call(parsed, name);

    if (credential === null) {
      if (present) {
        throw invalidCookie();
      }

      return null;
    }

    if (
      !present
      || (parsed as Record<string, unknown>)[name]
        !== credential
    ) {
      throw invalidCookie();
    }

    return credential;
  }

  clear(
    response: Pick<Response, 'clearCookie'>,
    kind: CoordinatedCredentialCookieKind,
    slot: unknown,
  ): void {
    response.clearCookie(
      this.name(kind, slot),
      this.options(),
    );
  }
}

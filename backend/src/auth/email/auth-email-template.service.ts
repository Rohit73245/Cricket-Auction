import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isCanonicalOneTimeToken,
} from '../token/one-time-token.service.js';

import type {
  AuthEmailMessage,
} from './auth-email-transport.service.js';

export type AuthEmailPurpose =
  | 'EMAIL_VERIFICATION'
  | 'PASSWORD_RESET';

export interface AuthEmailTemplateInput {
  readonly to: string;
  readonly token: string;
  readonly expiresAt: string;
}

export const AUTH_EMAIL_ROUTES = Object.freeze({
  EMAIL_VERIFICATION: '/auth/verify-email',
  PASSWORD_RESET: '/auth/reset-password',
});

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Email delivery temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AuthEmailTemplateService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  private createLink(
    purpose: AuthEmailPurpose,
    token: string,
  ): string {
    if (!isCanonicalOneTimeToken(token)) {
      throw unavailable();
    }

    const origin = this.config.frontendOrigin;

    if (
      typeof origin !== 'string' ||
      !origin
    ) {
      throw unavailable();
    }

    const base = new URL(origin);

    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.origin !== origin ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash
    ) {
      throw unavailable();
    }

    if (
      this.config.environment === 'production' &&
      base.protocol !== 'https:'
    ) {
      throw unavailable();
    }

    const link = new URL(
      AUTH_EMAIL_ROUTES[purpose],
      base.origin,
    );

    if (link.origin !== base.origin) {
      throw unavailable();
    }

    // Fragments are not included in ordinary HTTP requests.
    // The frontend must remove the fragment from the URL
    // after reading it and submit the token explicitly.
    link.hash = new URLSearchParams({
      token,
    }).toString();

    return link.toString();
  }

  private validateExpiry(
    purpose: AuthEmailPurpose,
    value: unknown,
  ): string {
    if (typeof value !== 'string') {
      throw unavailable();
    }

    const expiry = new Date(value);
    const timestamp = expiry.getTime();

    const ttl =
      purpose === 'EMAIL_VERIFICATION'
        ? this.config.emailVerificationTtlSeconds
        : this.config.passwordResetTtlSeconds;

    const maxTtl =
      purpose === 'EMAIL_VERIFICATION'
        ? 86400
        : 900;

    const now = Date.now();

    if (
      !Number.isSafeInteger(ttl) ||
      ttl <= 0 ||
      ttl > maxTtl ||
      !Number.isFinite(timestamp) ||
      expiry.toISOString() !== value ||
      timestamp <= now ||
      timestamp - now > ttl * 1000
    ) {
      throw unavailable();
    }

    return expiry.toISOString();
  }

  build(
    purpose: AuthEmailPurpose,
    input: AuthEmailTemplateInput,
  ): AuthEmailMessage {
    try {
      if (
        purpose !== 'EMAIL_VERIFICATION' &&
        purpose !== 'PASSWORD_RESET'
      ) {
        throw unavailable();
      }

      if (
        !input ||
        typeof input.to !== 'string' ||
        !input.to ||
        input.to.length > 254 ||
        /[\x00-\x20\x7f]/.test(input.to) ||
        !isCanonicalOneTimeToken(input.token)
      ) {
        throw unavailable();
      }

      const expiry = this.validateExpiry(
        purpose,
        input.expiresAt,
      );

      const link = this.createLink(
        purpose,
        input.token,
      );

      const verification =
        purpose === 'EMAIL_VERIFICATION';

      const subject = verification
        ? 'Verify your Cricket Auction email'
        : 'Reset your Cricket Auction password';

      const instruction = verification
        ? 'Verify your email address using the link below.'
        : 'Reset your password using the link below.';

      const text = [
        'Hello,',
        '',
        instruction,
        '',
        link,
        '',
        `This link expires at ${expiry} (UTC).`,
        'This link can be used only once.',
        '',
        'Do not share this link with anyone.',
        'If you did not request this email, you can ignore it.',
        '',
        'Cricket Auction',
      ].join('\n');

      return Object.freeze({
        to: input.to,
        subject,
        text,
      });
    } catch {
      throw unavailable();
    }
  }
}

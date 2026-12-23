import {
  googleChallengeCookieMaxAge,
} from '../google/google-challenge-timing.policy.js';

import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  GoogleChallengeIssuanceService,
} from '../google/google-challenge-issuance.service.js';

import {
  GoogleChallengeAcknowledgementService,
} from '../google/google-challenge-acknowledgement.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;
type CookieResponse = Pick<
  Response,
  'cookie' | 'getHeader' | 'setHeader' | 'removeHeader'
>;

@Injectable()
export class CoordinatedHttpGoogleChallengeService {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
    private readonly issuance: GoogleChallengeIssuanceService,
    private readonly acknowledgement: GoogleChallengeAcknowledgementService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly cookies: CoordinatedCredentialCookieService,
  ) {}

  private requireGoogleConfiguration(): void {
    if (!this.config.google?.clientId) {
      throw new ServiceUnavailableException(
        'Google authentication is temporarily unavailable.',
      );
    }
  }

  async issue(
    request: CookieRequest,
    response: CookieResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
  ) {
    this.requireGoogleConfiguration();

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'GOOGLE_CHALLENGE',
    );

    const result =
      await this.issuance.issueCoordinated(proof);

    let previousHeader: ReturnType<CookieResponse['getHeader']>;
    let captured = false;

    try {
      const remainingMs = googleChallengeCookieMaxAge(result.timing);

      const publicResult = Object.freeze({
        operationId: result.operationId,
        challengeSlot: result.cookieSlot,
        nonce: result.nonce,
        expiresAt: result.expiresAt,
      });

      const existing = response.getHeader('Set-Cookie');

      previousHeader = Array.isArray(existing)
        ? [...existing]
        : existing;

      captured = true;

      this.cookies.setChallengeWithRemainingLifetime(
        response,
        result.cookieSlot,
        result.browserBinding,
        remainingMs,
      );

      return publicResult;
    } catch {
      if (captured) {
        try {
          if (previousHeader === undefined) {
            response.removeHeader('Set-Cookie');
          } else {
            response.setHeader('Set-Cookie', previousHeader);
          }
        } catch {
          // Durable operation state remains authoritative.
        }
      }

      throw new ServiceUnavailableException(
        'Google authentication is temporarily unavailable.',
      );
    }
  }

  async acknowledge(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    challengeSlot: unknown,
  ) {
    this.requireGoogleConfiguration();

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'GOOGLE_CHALLENGE',
    );

    const binding = this.cookies.read(
      request,
      'challenge',
      challengeSlot,
    );

    if (binding === null) {
      throw new UnauthorizedException(
        'Invalid Google challenge acknowledgement.',
      );
    }

    const result = await this.acknowledgement.acknowledge(
      proof,
      challengeSlot,
      binding,
    );

    if (result.acknowledged !== true) {
      throw new ServiceUnavailableException(
        'Google authentication is temporarily unavailable.',
      );
    }

    return Object.freeze({
      acknowledged: true as const,
    });
  }
}

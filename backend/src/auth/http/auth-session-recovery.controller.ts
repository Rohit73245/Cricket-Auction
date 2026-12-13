import {
  BadRequestException,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

function validateRecoveryRequest(request: Request): void {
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
      'Session recovery requests must not contain a body or query parameters.',
    );
  }
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthSessionRecoveryController {
  constructor(
    private readonly authentication: AuthenticatedSessionService,
    private readonly revocations: SessionRevocationService,
  ) {}

  /**
   * Revoke only the session identified by a valid,
   * unexpired signed access credential.
   *
   * This endpoint does not read, issue, rotate or clear
   * refresh cookies and grants no protected access.
   */
  @Post('session-recovery')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async recover(
    @Req() request: Request,
  ): Promise<void> {
    validateRecoveryRequest(request);

    const identity =
      await this.authentication.verifyAccessIdentity(
        request,
      );

    try {
      const result =
        await this.revocations.revokeSession(
          identity.userId,
          identity.sessionId,
        );

      if (
        !result
        || (
          result.kind !== 'REVOKED'
          && result.kind !== 'ALREADY_REVOKED'
        )
      ) {
        throw unavailable();
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new UnauthorizedException(
          'Invalid authentication credentials.',
        );
      }

      throw unavailable();
    }
  }
}

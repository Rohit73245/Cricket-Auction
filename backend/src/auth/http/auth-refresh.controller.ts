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
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import type {
  Request,
  Response,
} from 'express';

import type {
  LoginHttpResponse,
} from './auth.controller.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  RefreshWorkflowService,
} from '../workflow/refresh-workflow.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  readOptionalRefreshEvidence,
} from './authenticated-session.service.js';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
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

  const contentLength = request.headers['content-length'];

  const hasPayload =
    request.headers['transfer-encoding'] !== undefined
    || (
      contentLength !== undefined
      && contentLength !== '0'
    );

  if (
    !emptyBody
    || Reflect.ownKeys(request.query).length !== 0
    || hasPayload
  ) {
    throw new BadRequestException(
      'Refresh requests must not contain a body or query parameters.',
    );
  }
}

@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthRefreshController {
  constructor(
    private readonly workflow: RefreshWorkflowService,
    private readonly cookies: RefreshCookieService,
    private readonly revocations: SessionRevocationService,
  ) {}

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('refreshToken')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginHttpResponse> {
    validateRequest(request);

    const signedEvidence = readOptionalRefreshEvidence(request);

    let presentedToken: string | null;

    try {
      presentedToken = this.cookies.read(request);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw invalidCredentials();
      }

      throw unavailable();
    }

    if (presentedToken === null) {
      throw invalidCredentials();
    }

    // Snapshot headers before committing any token rotation.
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

    const result = signedEvidence === null
      ? await this.workflow.refresh(presentedToken)
      : await this.workflow.refreshBound(
          presentedToken,
          signedEvidence,
        );

    try {
      const publicResponse: LoginHttpResponse =
        Object.freeze({
          userId: result.userId,
          accessToken: result.accessToken,
          tokenType: result.tokenType,
          expiresIn: result.expiresIn,
        });

      this.cookies.set(
        response,
        result.refreshToken,
        new Date(result.sessionExpiresAt),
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
        // Continue to best-effort revocation.
      }

      // Rotation already committed. Revoke only this session.
      try {
        await this.revocations.revokeSession(
          result.userId,
          result.sessionId,
        );
      } catch {
        // Never expose credentials or internal failures.
      }

      throw unavailable();
    }
  }
}

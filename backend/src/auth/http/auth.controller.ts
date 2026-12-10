import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import type { Response } from 'express';

import type { RegisterDto } from '../dto/register.dto.js';
import type { LoginDto } from '../dto/login.dto.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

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
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  RegistrationWorkflowService,
} from '../workflow/registration-workflow.service.js';

import {
  LoginWorkflowService,
} from '../workflow/login-workflow.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

export type LoginHttpResponse = Readonly<{
  userId: string;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}>;

@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthController {
  constructor(
    private readonly registration: RegistrationWorkflowService,
    private readonly loginWorkflow: LoginWorkflowService,
    private readonly cookies: RefreshCookieService,
    private readonly revocations: SessionRevocationService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('registration')
  async register(
    @AuthBody('REGISTER') body: RegisterDto,
  ): Promise<OwnAccountResponse> {
    const account = await this.registration.register(body);

    return Object.freeze({
      id: account.id,
      fullName: account.fullName,
      username: account.username,
      email: account.email,
      emailVerified: account.emailVerified,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    });
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('login')
  async login(
    @AuthBody('LOGIN') body: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginHttpResponse> {
    const result = await this.loginWorkflow.login(body);

    const existingCookieHeader = response.getHeader('Set-Cookie');
    const previousCookieHeader = Array.isArray(existingCookieHeader)
      ? [...existingCookieHeader]
      : existingCookieHeader;

    try {
      const publicResponse: LoginHttpResponse = Object.freeze({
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
      // Roll back any partially issued cookie header.
      // Preserve unrelated cookies present before issuance.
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
        // Do not allow header restoration failure to
        // prevent best-effort session revocation.
      }

      // Session creation has already committed.
      // Compensate only the newly created session.
      try {
        await this.revocations.revokeSession(
          result.userId,
          result.sessionId,
        );
      } catch {
        // Never expose credentials or compensation errors.
        // An undisclosed session may remain until expiry.
      }

      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }
  }
}

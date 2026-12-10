import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

import {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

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
      'Account requests must not contain a body or query parameters.',
    );
  }
}

@Controller('auth')
export class AuthAccountController {
  constructor(
    private readonly authentication: AuthenticatedSessionService,
    private readonly accounts: AccountLookupService,
  ) {}

  @Get('me')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('ownAccount')
  async me(
    @Req() request: Request,
  ): Promise<OwnAccountResponse> {
    validateRequest(request);

    // Signed credentials alone are insufficient.
    // Protected resources require an active session.
    const authenticated =
      await this.authentication.requireActiveSession(request);

    const userId = authenticated.session.userId;

    let account: OwnAccountResponse | null;

    try {
      account = await this.accounts.findOwnAccountById(
        userId,
      );
    } catch {
      throw unavailable();
    }

    if (account === null) {
      throw invalidCredentials();
    }

    if (account.id !== userId) {
      throw unavailable();
    }

    // Explicit projection prevents accidental exposure
    // of wider internal account records.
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
}

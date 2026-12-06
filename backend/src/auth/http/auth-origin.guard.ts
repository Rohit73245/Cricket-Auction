import {
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';

import type {
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';

import type {
  Request,
} from 'express';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isTrustedOrigin,
} from './trusted-origin.policy.js';

function forbiddenOrigin(): ForbiddenException {
  return new ForbiddenException(
    'Request origin is not allowed.',
  );
}

@Injectable()
export class AuthOriginGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  canActivate(
    context: ExecutionContext,
  ): boolean {
    if (context.getType() !== 'http') {
      throw forbiddenOrigin();
    }

    const request = context
      .switchToHttp()
      .getRequest<Request>();

    if (!request || !request.headers) {
      throw forbiddenOrigin();
    }

    const origin: unknown =
      request.headers.origin;

    if (!isTrustedOrigin(origin, this.config)) {
      throw forbiddenOrigin();
    }

    const rawHeaders: unknown =
      request.rawHeaders;

    if (
      !Array.isArray(rawHeaders)
      || rawHeaders.length % 2 !== 0
    ) {
      throw forbiddenOrigin();
    }

    let originCount = 0;

    for (
      let index = 0;
      index < rawHeaders.length;
      index += 2
    ) {
      const name: unknown = rawHeaders[index];
      const value: unknown = rawHeaders[index + 1];

      if (
        typeof name !== 'string'
        || typeof value !== 'string'
      ) {
        throw forbiddenOrigin();
      }

      if (name.toLowerCase() !== 'origin') {
        continue;
      }

      originCount += 1;

      if (value !== origin) {
        throw forbiddenOrigin();
      }
    }

    if (originCount !== 1) {
      throw forbiddenOrigin();
    }

    return true;
  }
}

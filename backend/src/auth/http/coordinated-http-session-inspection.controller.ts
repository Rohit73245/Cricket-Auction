import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthOriginGuard } from './auth-origin.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';
import { AuthenticatedSessionService } from './authenticated-session.service.js';
import { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';
import { CoordinatedSessionInspectionService } from '../session/coordinated-session-inspection.service.js';

import { RefreshTokenService } from '../session/refresh-token.service.js';

@Controller('auth/coordinated/session')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpSessionInspectionController {
  constructor(
    private readonly authentication: AuthenticatedSessionService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly inspections: CoordinatedSessionInspectionService,
  ) {}

  private readonly refreshTokens = new RefreshTokenService();

  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('ownAccount')
  async inspect(@Req() request: Request, @Body() body: unknown) {
    if (
      Reflect.ownKeys(request.query).length !== 0 ||
      body === null ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(body))
    ) {
      throw new BadRequestException('Invalid authentication request.');
    }

    const fields = ['contextSlot', 'contextRevision'];
    const keys = Reflect.ownKeys(body);

    if (
      keys.length !== fields.length ||
      keys.some((key) => typeof key !== 'string' || !fields.includes(key))
    ) {
      throw new BadRequestException('Invalid authentication request.');
    }

    const read = (field: string): string => {
      const descriptor = Object.getOwnPropertyDescriptor(body, field);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        typeof descriptor.value !== 'string' ||
        descriptor.value.length === 0 ||
        descriptor.value.length > 64
      ) {
        throw new BadRequestException('Invalid authentication request.');
      }
      return descriptor.value;
    };

    const proof = this.proofs.context(
      request,
      read('contextSlot'),
      read('contextRevision'),
    );

    const identity = await this.authentication.verifyAccessIdentity(request);

    if (
      typeof proof.cookieSlot !== 'string' ||
      typeof proof.credential !== 'string' ||
      typeof proof.expectedRevision !== 'bigint'
    ) {
      throw new BadRequestException('Invalid authentication context proof.');
    }

    const result = await this.inspections.inspect(
      {
        userId: identity.userId,
        sessionId: identity.sessionId,
        expiresAt: identity.expiresAt,
      },
      {
        cookieSlot: proof.cookieSlot,
        credential: proof.credential,
        expectedRevision: proof.expectedRevision,
      },
    );

    return Object.freeze({
      status: result.status,
      userId: result.userId,
      sessionId: result.sessionId,
      contextRevision: result.contextRevision.toString(),
    });
  }

  @Post('inspect-expired')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('ownAccount')
  async inspectExpired(@Req() request: Request, @Body() body: unknown) {
    if (
      Reflect.ownKeys(request.query).length !== 0 ||
      body === null ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(body))
    ) {
      throw new BadRequestException('Invalid authentication request.');
    }

    const fields = ['contextSlot', 'contextRevision', 'refreshSlot'];
    const keys = Reflect.ownKeys(body);

    if (
      keys.length !== fields.length ||
      keys.some((key) => typeof key !== 'string' || !fields.includes(key))
    ) {
      throw new BadRequestException('Invalid authentication request.');
    }

    const read = (field: string): string => {
      const descriptor = Object.getOwnPropertyDescriptor(body, field);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        typeof descriptor.value !== 'string' ||
        descriptor.value.length === 0 ||
        descriptor.value.length > 64
      ) {
        throw new BadRequestException('Invalid authentication request.');
      }
      return descriptor.value;
    };

    const proof = this.proofs.context(
      request,
      read('contextSlot'),
      read('contextRevision'),
    );

    const identity =
      await this.authentication.verifyRestrictedLogoutIdentity(request);

    const refresh = this.proofs.refresh(
      request,
      read('refreshSlot'),
    );

    if (
      typeof proof.cookieSlot !== 'string' ||
      typeof proof.credential !== 'string' ||
      typeof proof.expectedRevision !== 'bigint'
    ) {
      throw new BadRequestException('Invalid authentication context proof.');
    }

    const result = await this.inspections.inspectExpired(
      {
        userId: identity.userId,
        sessionId: identity.sessionId,
        expiresAt: identity.expiresAt,
      },
      {
        cookieSlot: proof.cookieSlot,
        credential: proof.credential,
        expectedRevision: proof.expectedRevision,
      },
      {
        refreshHash: this.refreshTokens.hashPresentedToken(
          refresh.credential,
        ),
        refreshCookieSlot: refresh.cookieSlot,
      },
    );

    return Object.freeze({
      status: result.status,
      userId: result.userId,
      sessionId: result.sessionId,
      contextRevision: result.contextRevision.toString(),
    });
  }
}

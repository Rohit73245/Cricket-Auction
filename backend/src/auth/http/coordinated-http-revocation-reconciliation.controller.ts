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
import { CoordinatedRevocationService } from '../session/coordinated-revocation.service.js';
import { RefreshTokenService } from '../session/refresh-token.service.js';

@Controller('auth/coordinated/revocation')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpRevocationReconciliationController {
  constructor(
    private readonly authentication: AuthenticatedSessionService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly revocations: CoordinatedRevocationService,
  ) {}

  private readonly refreshTokens = new RefreshTokenService();

  @Post('reconcile')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async reconcile(@Req() request: Request, @Body() body: unknown) {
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

    const result = await this.revocations.execute(
      { userId: identity.userId, sessionId: identity.sessionId },
      {
        cookieSlot: proof.cookieSlot,
        credential: proof.credential,
        expectedRevision: proof.expectedRevision,
      },
      { kind: 'VERIFIED_RECONCILIATION' },
    );

    return Object.freeze({
      contextRevision: result.contextRevision.toString(),
    });
  }

  @Post('reconcile-expired')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async reconcileExpired(@Req() request: Request, @Body() body: unknown) {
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

    const result = await this.revocations.execute(
      { userId: identity.userId, sessionId: identity.sessionId },
      {
        cookieSlot: proof.cookieSlot,
        credential: proof.credential,
        expectedRevision: proof.expectedRevision,
      },
      {
        kind: 'RESTRICTED_REVOKED_RECONCILIATION',
        refreshHash: this.refreshTokens.hashPresentedToken(
          refresh.credential,
        ),
        refreshCookieSlot: refresh.cookieSlot,
      },
    );

    return Object.freeze({
      contextRevision: result.contextRevision.toString(),
    });
  }
}

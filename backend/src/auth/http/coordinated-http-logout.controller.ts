import {
  BadRequestException,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import { AuthOriginGuard } from './auth-origin.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';
import { CoordinatedHttpLogoutService } from './coordinated-http-logout.service.js';

function readBody(
  request: Request,
  keys: readonly string[],
): Record<string, string> {
  const body: unknown = request.body;

  if (
    !request.query ||
    Reflect.ownKeys(request.query).length !== 0 ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    (Object.getPrototypeOf(body) !== Object.prototype &&
      Object.getPrototypeOf(body) !== null)
  ) {
    throw new BadRequestException('Invalid logout request.');
  }

  const actual = Reflect.ownKeys(body);

  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== 'string' || !keys.includes(key))
  ) {
    throw new BadRequestException('Invalid logout request.');
  }

  const result: Record<string, string> = {};

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(body, key);

    if (
      !descriptor ||
      !('value' in descriptor) ||
      typeof descriptor.value !== 'string' ||
      descriptor.value.length === 0 ||
      descriptor.value.length > 64
    ) {
      throw new BadRequestException('Invalid logout request.');
    }

    result[key] = descriptor.value;
  }

  return result;
}

@Controller('auth/coordinated/logout')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpLogoutController {
  constructor(private readonly logout: CoordinatedHttpLogoutService) {}

  @Post('prepare')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async prepare(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'requestId',
    ]);

    return this.logout.prepare(
      request,
      response,
      body.contextSlot,
      body.contextRevision,
      body.requestId,
    );
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async confirm(@Req() request: Request) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
    ]);

    return this.logout.confirm(
      request,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
    );
  }

  @Post('execute')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async execute(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
      'refreshSlot',
    ]);

    return this.logout.execute(
      request,
      response,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
      body.refreshSlot,
    );
  }

  @Post('recover-reloaded')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async recoverReloaded(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
      'operationId',
      'refreshSlot',
    ]);

    return this.logout.recoverReloaded(
      request,
      response,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
      body.operationId,
      body.refreshSlot,
    );
  }

  @Post('resolve-expired')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async resolveExpired(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
      'operationId',
      'refreshSlot',
    ]);

    return this.logout.resolveExpired(
      request,
      response,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
      body.operationId,
      body.refreshSlot,
    );
  }

  @Post('status')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async status(@Req() request: Request) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
    ]);

    return this.logout.status(
      request,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
    );
  }

  @Post('acknowledge')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async acknowledge(@Req() request: Request) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'operationSlot',
    ]);

    return this.logout.acknowledge(
      request,
      body.contextSlot,
      body.contextRevision,
      body.operationSlot,
    );
  }

  @Post('preparation-status')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async preparationStatus(@Req() request: Request) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'requestId',
    ]);

    return this.logout.preparationStatus(
      request,
      body.contextSlot,
      body.contextRevision,
      body.requestId,
    );
  }

  @Post('cancel-preparation')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('logout')
  async cancelPreparation(@Req() request: Request) {
    const body = readBody(request, [
      'contextSlot',
      'contextRevision',
      'requestId',
    ]);

    return this.logout.cancelPreparation(
      request,
      body.contextSlot,
      body.contextRevision,
      body.requestId,
    );
  }
}

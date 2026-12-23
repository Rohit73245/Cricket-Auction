import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import type { Request } from 'express';

import { AuthOriginGuard } from './auth-origin.guard.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  CoordinatedHttpRecoveryService,
} from './coordinated-http-recovery.service.js';

import {
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

const fields = [
  'contextSlot',
  'contextRevision',
  'operationSlot',
  'kind',
] as const;

@Controller('auth/coordinated/session')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpRecoveryController {
  constructor(
    @Inject(CoordinatedHttpRecoveryService)
    private readonly workflow: CoordinatedHttpRecoveryService,
  ) {}

  @Post('recover')
  @AuthRateLimit('logout')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async recover(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.recover(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.kind,
    );
  }

  @Post('acknowledge')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async acknowledge(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.acknowledge(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.kind,
    );
  }

  @Post('reconcile')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async reconcile(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.reconcile(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.kind,
    );
  }
}

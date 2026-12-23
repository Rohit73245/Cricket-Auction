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
  CoordinatedHttpStatusService,
} from './coordinated-http-status.service.js';

import {
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

const fields = [
  'contextSlot',
  'contextRevision',
  'operationSlot',
  'kind',
] as const;

@Controller('auth/coordinated/operation')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpStatusController {
  constructor(
    @Inject(CoordinatedHttpStatusService)
    private readonly workflow: CoordinatedHttpStatusService,
  ) {}

  @Post('status')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async status(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.status(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.kind,
    );
  }

  @Post('finalize-failure')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async finalizeFailure(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.finalizeFailure(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.kind,
    );
  }

}

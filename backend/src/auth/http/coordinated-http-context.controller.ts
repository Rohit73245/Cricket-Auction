import { validateCoordinatedRequest } from './coordinated-http-request.policy.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';

import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

import {
  CoordinatedHttpContextService,
} from './coordinated-http-context.service.js';

type PrepareKind = Parameters<
  CoordinatedHttpContextService['prepareOperation']
>[4];

type ConfirmKind = Parameters<
  CoordinatedHttpContextService['confirmOperation']
>[4];

@Controller('auth/coordinated')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpContextController {
  constructor(
    @Inject(CoordinatedHttpContextService)
    private readonly workflow:
      CoordinatedHttpContextService,
  ) {}

  @Post('context/prepare')
  @AuthRateLimit('coordinatedContextPrepare')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async prepareContext(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    validateCoordinatedRequest(request, body, []);

    return this.workflow.prepareContext(response);
  }

  @Post('context/confirm')
  @AuthRateLimit('coordinatedContextConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async confirmContext(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      ['contextSlot'],
    );

    return this.workflow.confirmContext(
      request,
      fields.contextSlot,
    );
  }

  @Post('operation/prepare')
  @AuthRateLimit('coordinatedOperationPrepare')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async prepareOperation(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      ['contextSlot', 'contextRevision', 'kind'],
    );

    return this.workflow.prepareOperation(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.kind as PrepareKind,
    );
  }

  @Post('operation/preparation-prepare')
  @AuthRateLimit('coordinatedOperationPrepare')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async prepareDurableOperation(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      [
        'contextSlot',
        'contextRevision',
        'kind',
        'requestId',
      ],
    );

    return this.workflow.prepareDurableOperation(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.kind,
      fields.requestId,
    );
  }

  @Post('operation/preparation-cancel')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async cancelPreparationRequest(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      [
        'contextSlot',
        'contextRevision',
        'kind',
        'requestId',
      ],
    );

    return this.workflow.cancelPreparationRequest(
      request,
      fields.contextSlot,
      fields.contextRevision,
      fields.kind,
      fields.requestId,
    );
  }

  @Post('operation/preparation-status')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async preparationStatus(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      [
        'contextSlot',
        'contextRevision',
        'kind',
        'requestId',
      ],
    );

    return this.workflow.preparationStatus(
      request,
      fields.contextSlot,
      fields.contextRevision,
      fields.kind,
      fields.requestId,
    );
  }

  @Post('operation/abandonment-status')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async abandonmentStatus(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      ['contextSlot', 'contextRevision'],
    );

    return this.workflow.abandonmentStatus(
      request,
      fields.contextSlot,
      fields.contextRevision,
    );
  }

  @Post('operation/abandon')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async abandonOperation(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      [
        'contextSlot',
        'contextRevision',
        'operationId',
      ],
    );

    return this.workflow.abandonOperation(
      request,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationId,
    );
  }

  @Post('operation/confirm')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async confirmOperation(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      [
        'contextSlot',
        'contextRevision',
        'operationSlot',
        'kind',
      ],
    );

    return this.workflow.confirmOperation(
      request,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
      fields.kind as ConfirmKind,
    );
  }
}

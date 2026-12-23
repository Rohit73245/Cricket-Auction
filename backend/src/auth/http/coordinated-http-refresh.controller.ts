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
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import { AuthOriginGuard } from './auth-origin.guard.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  CoordinatedHttpRefreshService,
} from './coordinated-http-refresh.service.js';

import {
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

const fields = [
  'contextSlot',
  'contextRevision',
  'operationSlot',
  'refreshSlot',
] as const;

@Controller('auth/coordinated/session')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpRefreshController {
  constructor(
    @Inject(CoordinatedHttpRefreshService)
    private readonly workflow: CoordinatedHttpRefreshService,
  ) {}

  @Post('refresh')
  @AuthRateLimit('refreshToken')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async refresh(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = validateCoordinatedRequest(
      request,
      body,
      [...fields, 'signedEvidence'],
    );

    if (!input.signedEvidence) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    return this.workflow.refresh(
      request,
      response,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.refreshSlot,
      input.signedEvidence,
    );
  }

  @Post('restore-acknowledged-login')
  @AuthRateLimit('refreshToken')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async restoreAcknowledgedLogin(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = validateCoordinatedRequest(
      request,
      body,
      [
        ...fields,
        'predecessorOperationId',
        'userId',
        'sessionId',
      ],
    );

    if (
      typeof input.predecessorOperationId !== 'string' ||
      typeof input.userId !== 'string' ||
      typeof input.sessionId !== 'string'
    ) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    return this.workflow.restoreAcknowledgedLogin(
      request,
      response,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.refreshSlot,
      Object.freeze({
        operationId: input.predecessorOperationId,
        userId: input.userId,
        sessionId: input.sessionId,
      }),
    );
  }

  @Post('restore')
  @AuthRateLimit('refreshToken')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async restore(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = validateCoordinatedRequest(
      request,
      body,
      fields,
    );

    return this.workflow.restore(
      request,
      response,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      input.refreshSlot,
    );
  }
}

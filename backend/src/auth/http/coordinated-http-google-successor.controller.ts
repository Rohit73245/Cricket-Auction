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
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

import {
  CoordinatedHttpGoogleSuccessorService,
} from './coordinated-http-google-successor.service.js';

const fields = [
  'contextSlot',
  'contextRevision',
  'predecessorSlot',
  'successorSlot',
] as const;

@Controller('auth/coordinated/google')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpGoogleSuccessorController {
  constructor(
    @Inject(CoordinatedHttpGoogleSuccessorService)
    private readonly workflow:
      CoordinatedHttpGoogleSuccessorService,
  ) {}

  @Post('enrollment/verify-successor')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async verify(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    return this.workflow.verify(
      request,
      input.contextSlot,
      input.contextRevision,
      input.predecessorSlot,
      input.successorSlot,
    );
  }
}

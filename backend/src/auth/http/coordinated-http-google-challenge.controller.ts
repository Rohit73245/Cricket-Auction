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

import { AuthOriginGuard } from './auth-origin.guard.js';
import { AuthRateLimit } from '../rate-limit/auth-rate-limit.decorator.js';
import { validateCoordinatedRequest } from './coordinated-http-request.policy.js';
import { CoordinatedHttpGoogleChallengeService } from './coordinated-http-google-challenge.service.js';

@Controller('auth/coordinated/google/challenge')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpGoogleChallengeController {
  constructor(
    @Inject(CoordinatedHttpGoogleChallengeService)
    private readonly workflow: CoordinatedHttpGoogleChallengeService,
  ) {}

  @Post('issue')
  @AuthRateLimit('googleAuthentication')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async issue(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const fields = validateCoordinatedRequest(
      request,
      body,
      ['contextSlot', 'contextRevision', 'operationSlot'],
    );

    return this.workflow.issue(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
    );
  }

  @Post('acknowledge')
  @AuthRateLimit('googleAuthentication')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async acknowledge(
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
        'challengeSlot',
      ],
    );

    return this.workflow.acknowledge(
      request,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
      fields.challengeSlot,
    );
  }
}

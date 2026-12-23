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
import { CoordinatedHttpGoogleAuthenticationService } from './coordinated-http-google-authentication.service.js';

@Controller('auth/coordinated/google')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpGoogleAuthenticationController {
  constructor(
    @Inject(CoordinatedHttpGoogleAuthenticationService)
    private readonly workflow: CoordinatedHttpGoogleAuthenticationService,
  ) {}

  @Post('login')
  @AuthRateLimit('googleAuthentication')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async authenticate(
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
        'operationSlot',
        'challengeSlot',
        'nonce',
        'credential',
      ],
    );

    return this.workflow.authenticate(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
      fields.challengeSlot,
      fields.nonce,
      fields.credential,
    );
  }

  @Post('enrollment')
  @AuthRateLimit('googleAuthentication')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async completeEnrollment(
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
        'operationSlot',
        'enrollmentSlot',
        'token',
        'fullName',
        'username',
      ],
    );

    return this.workflow.completeEnrollment(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
      fields.enrollmentSlot,
      fields.token,
      fields.fullName,
      fields.username,
    );
  }

  @Post('enrollment/continue')
  @AuthRateLimit('googleAuthentication')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async continueEnrollment(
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
        'operationSlot',
      ],
    );

    return this.workflow.continueEnrollment(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
    );
  }
}

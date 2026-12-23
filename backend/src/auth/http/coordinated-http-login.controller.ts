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

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  CoordinatedHttpLoginService,
} from './coordinated-http-login.service.js';

import {
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

@Controller('auth/coordinated')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpLoginController {
  constructor(
    @Inject(CoordinatedHttpLoginService)
    private readonly workflow: CoordinatedHttpLoginService,
  ) {}

  @Post('login')
  @AuthRateLimit('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async login(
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
        'identifier',
        'password',
      ],
    );

    return this.workflow.login(
      request,
      response,
      fields.contextSlot,
      fields.contextRevision,
      fields.operationSlot,
      {
        identifier: fields.identifier,
        password: fields.password,
      },
    );
  }
}

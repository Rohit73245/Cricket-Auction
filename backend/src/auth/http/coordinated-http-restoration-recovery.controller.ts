import {
  BadRequestException,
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
  CoordinatedRestorationRecoveryWorkflowService,
} from '../workflow/coordinated-restoration-recovery-workflow.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  validateCoordinatedRequest,
} from './coordinated-http-request.policy.js';

import {
  validateRestorationPredecessor,
} from '../session/coordinated-restoration-predecessor.policy.js';

const fields = [
  'contextSlot',
  'contextRevision',
  'operationSlot',
  'predecessorOperationId',
  'originalRevision',
  'userId',
  'sessionId',
] as const;

@Controller('auth/coordinated/session')
@UseGuards(AuthOriginGuard)
export class CoordinatedHttpRestorationRecoveryController {
  constructor(
    @Inject(CoordinatedRestorationRecoveryWorkflowService)
    private readonly workflow:
      CoordinatedRestorationRecoveryWorkflowService,
    @Inject(CoordinatedHttpCredentialService)
    private readonly proofs:
      CoordinatedHttpCredentialService,
    @Inject(CoordinatedCredentialCookieService)
    private readonly cookies:
      CoordinatedCredentialCookieService,
  ) {}

  @Post('recover-restoration')
  @AuthRateLimit('coordinatedOperationConfirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async recover(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = validateCoordinatedRequest(
      request, body, fields,
    );

    if (
      typeof input.originalRevision !== 'string' ||
      input.originalRevision.length > 19 ||
      !/^[1-9][0-9]*$/.test(input.originalRevision) ||
      typeof input.predecessorOperationId !== 'string' ||
      typeof input.userId !== 'string' ||
      typeof input.sessionId !== 'string'
    ) {
      throw new BadRequestException(
        'Invalid restoration recovery request.',
      );
    }

    const originalRevision = BigInt(
      input.originalRevision,
    );

    if (originalRevision > 9223372036854775805n) {
      throw new BadRequestException(
        'Invalid restoration recovery revision.',
      );
    }

    const predecessor = validateRestorationPredecessor({
      operationId: input.predecessorOperationId,
      userId: input.userId,
      sessionId: input.sessionId,
    });

    const proof = this.proofs.operation(
      request,
      input.contextSlot,
      input.contextRevision,
      input.operationSlot,
      'SESSION_RESTORE',
    );

    const result = await this.workflow.recover(
      proof,
      slot => this.cookies.read(request, 'refresh', slot),
      predecessor,
      originalRevision,
    );

    return Object.freeze({
      operationId: result.operationId,
      userId: result.userId,
      sessionId: result.sessionId,
      accessToken: result.accessToken,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      contextRevision: result.contextRevision.toString(),
      contextExpiresAt: result.contextExpiresAt,
      sessionCreatedAt: result.sessionCreatedAt,
      sessionExpiresAt: result.sessionExpiresAt,
      refreshCookieSlot: result.refreshCookieSlot,
      refreshGeneration: result.refreshGeneration.toString(),
    });
  }
}

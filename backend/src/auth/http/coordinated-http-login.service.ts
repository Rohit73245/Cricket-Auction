import { Injectable } from '@nestjs/common';

import type { Request } from 'express';

import type { LoginDto } from '../dto/login.dto.js';

import {
  CoordinatedLoginWorkflowService,
} from '../workflow/coordinated-login-workflow.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  deliverCoordinatedSession,
  type SessionDeliveryResponse,
} from './coordinated-session-delivery.policy.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;

@Injectable()
export class CoordinatedHttpLoginService {
  constructor(
    private readonly workflow: CoordinatedLoginWorkflowService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly cookies: CoordinatedCredentialCookieService,
  ) {}

  async login(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    input: LoginDto,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'EMAIL_LOGIN',
    );

    const result = await this.workflow.login(input, proof);

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }
}

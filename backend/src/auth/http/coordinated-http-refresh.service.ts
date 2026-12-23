import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedRefreshWorkflowService,
} from '../workflow/coordinated-refresh-workflow.service.js';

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

import {
  validateRestorationPredecessor,
  type RestorationPredecessor,
} from '../session/coordinated-restoration-predecessor.policy.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;

@Injectable()
export class CoordinatedHttpRefreshService {
  constructor(
    private readonly workflow: CoordinatedRefreshWorkflowService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly cookies: CoordinatedCredentialCookieService,
  ) {}

  async refresh(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    refreshSlot: unknown,
    signedEvidence: unknown,
  ) {
    if (
      typeof signedEvidence !== 'string' ||
      signedEvidence.length === 0
    ) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'SESSION_REFRESH',
    );

    const refresh = this.proofs.refresh(
      request,
      refreshSlot,
    );

    const result = await this.workflow.refresh(
      refresh.credential,
      refresh.cookieSlot,
      proof,
      signedEvidence,
    );

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }

  async restoreAcknowledgedLogin(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    refreshSlot: unknown,
    predecessor: RestorationPredecessor,
  ) {
    const identity =
      validateRestorationPredecessor(predecessor);

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'SESSION_RESTORE',
    );

    const refresh = this.proofs.refresh(
      request,
      refreshSlot,
    );

    const result =
      await this.workflow.restoreAcknowledgedLogin(
        refresh.credential,
        refresh.cookieSlot,
        proof,
        identity,
      );

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }

  async restore(
    request: CookieRequest,
    response: SessionDeliveryResponse,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    refreshSlot: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'SESSION_RESTORE',
    );

    const refresh = this.proofs.refresh(
      request,
      refreshSlot,
    );

    const result = await this.workflow.restore(
      refresh.credential,
      refresh.cookieSlot,
      proof,
    );

    return deliverCoordinatedSession(
      response,
      this.cookies,
      proof.context,
      result,
    );
  }
}

import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthLostResponseRecoveryService,
} from '../operation/auth-lost-response-recovery.service.js';

import {
  AuthSessionAcknowledgementService,
} from '../operation/auth-session-acknowledgement.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;

type RecoveryKind =
  | 'EMAIL_LOGIN'
  | 'GOOGLE_LOGIN'
  | 'GOOGLE_ENROLLMENT'
  | 'SESSION_REFRESH'
  | 'SESSION_RESTORE';

function validateKind(value: unknown): RecoveryKind {
  switch (value) {
    case 'EMAIL_LOGIN':
    case 'GOOGLE_LOGIN':
    case 'GOOGLE_ENROLLMENT':
    case 'SESSION_REFRESH':
    case 'SESSION_RESTORE':
      return value;
    default:
      throw new BadRequestException(
        'Invalid authentication operation kind.',
      );
  }
}

@Injectable()
export class CoordinatedHttpRecoveryService {
  constructor(
    private readonly recovery:
      AuthLostResponseRecoveryService,
    private readonly acknowledgement:
      AuthSessionAcknowledgementService,
    private readonly proofs:
      CoordinatedHttpCredentialService,
    private readonly cookies:
      CoordinatedCredentialCookieService,
  ) {}

  async recover(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      validateKind(kind),
    );

    const result =
      await this.recovery.recoverWithAuthoritativeCookie(
        proof,
        slot => this.cookies.read(
          request, 'refresh', slot,
        ),
      );

    return Object.freeze({
      outcome: result.outcome,
      contextRevision:
        result.contextRevision.toString(),
    });
  }

  async acknowledge(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      validateKind(kind),
    );

    const result =
      await this.acknowledgement
        .acknowledgeWithAuthoritativeCookie(
          proof,
          slot => this.cookies.read(
            request, 'refresh', slot,
          ),
        );

    return Object.freeze({
      acknowledged: result.acknowledged,
      outcome: result.outcome,
    });
  }

  async reconcile(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      validateKind(kind),
    );

    const result =
      await this.acknowledgement.reconcileWithAuthoritativeCookie(
        proof,
        slot => this.cookies.read(request, 'refresh', slot),
      );

    return Object.freeze({
      operationId: result.operationId,
      userId: result.userId,
      sessionId: result.sessionId,
      contextRevision: result.contextRevision.toString(),
      contextExpiresAt: result.contextExpiresAt.toISOString(),
      sessionCreatedAt: result.sessionCreatedAt.toISOString(),
      sessionExpiresAt: result.sessionExpiresAt.toISOString(),
      refreshCookieSlot: result.refreshCookieSlot,
      refreshGeneration: result.refreshGeneration.toString(),
    });
  }
}

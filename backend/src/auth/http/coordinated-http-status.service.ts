import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthOperationStatusService,
} from '../operation/auth-operation-status.service.js';

import {
  hasAuthoritativeStatusRevisionTransition,
  isReconciliationKind,
} from '../operation/auth-operation-status.policy.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

@Injectable()
export class CoordinatedHttpStatusService {
  constructor(
    private readonly operations: AuthOperationStatusService,
    private readonly proofs: CoordinatedHttpCredentialService,
  ) {}

  async status(
    request: Pick<Request, 'headers' | 'cookies'>,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: unknown,
  ) {
    if (!isReconciliationKind(kind)) {
      throw new BadRequestException(
        'Invalid authentication operation kind.',
      );
    }

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      kind,
    );

    const result = await this.operations.status(proof);

    if (
      typeof result.originalRevision !== 'bigint' ||
      typeof result.contextRevision !== 'bigint' ||
      result.originalRevision < 1n ||
      result.contextRevision < result.originalRevision ||
      result.contextRevision > 9223372036854775807n ||
      !hasAuthoritativeStatusRevisionTransition(
        kind,
        result.outcome,
        result.originalRevision,
        result.contextRevision,
      )
    ) {
      throw new ConflictException(
        'Authentication operation status unavailable.',
      );
    }

    return Object.freeze({
      outcome: result.outcome,
      contextRevision: result.contextRevision.toString(),
      originalRevision: result.originalRevision.toString(),
    });
  }

  async finalizeFailure(
    request: Pick<Request, 'headers' | 'cookies'>,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: unknown,
  ) {
    if (kind !== 'EMAIL_LOGIN') {
      throw new BadRequestException(
        'Invalid authentication operation kind.',
      );
    }

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      'EMAIL_LOGIN',
    );

    const result =
      await this.operations.finalizeEmailLoginFailure(proof);

    if (
      result.outcome !== 'FAILED'
      || typeof result.contextRevision !== 'bigint'
      || result.contextRevision < 1n
      || result.contextRevision !==
        proof.context.expectedRevision
    ) {
      throw new ConflictException(
        'Authentication operation status unavailable.',
      );
    }

    return Object.freeze({
      outcome: 'FAILED' as const,
      contextRevision: result.contextRevision.toString(),
    });
  }

}

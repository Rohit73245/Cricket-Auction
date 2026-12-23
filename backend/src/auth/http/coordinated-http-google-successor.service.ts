import {
  Injectable,
  BadRequestException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedGoogleSuccessorVerificationService,
} from '../google/coordinated-google-successor-verification.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

@Injectable()
export class CoordinatedHttpGoogleSuccessorService {
  constructor(
    private readonly verification:
      CoordinatedGoogleSuccessorVerificationService,
    private readonly proofs:
      CoordinatedHttpCredentialService,
  ) {}

  async verify(
    request: Pick<Request, 'headers' | 'cookies'>,
    contextSlot: unknown,
    revision: unknown,
    predecessorSlot: unknown,
    successorSlot: unknown,
  ) {
    if (
      predecessorSlot === successorSlot
      || predecessorSlot === contextSlot
      || successorSlot === contextSlot
    ) {
      throw new BadRequestException(
        'Invalid Google enrollment verification request.',
      );
    }

    const predecessor = this.proofs.operation(
      request,
      contextSlot,
      revision,
      predecessorSlot,
      'GOOGLE_LOGIN',
    );

    const successor = this.proofs.operation(
      request,
      contextSlot,
      revision,
      successorSlot,
      'GOOGLE_ENROLLMENT',
    );

    const result = await this.verification.verify(
      predecessor,
      successor,
    );

    return Object.freeze({
      verified: result.verified,
      predecessorOperationId: result.predecessorOperationId,
      successorOperationId: result.successorOperationId,
      contextRevision: result.contextRevision.toString(),
      operationExpiresAt: result.operationExpiresAt.toISOString(),
      enrollmentExpiresAt: result.enrollmentExpiresAt.toISOString(),
      enrollmentSlot: result.enrollmentSlot,
    });
  }
}

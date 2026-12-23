import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;

const MAX_REVISION = 9223372036854775807n;

@Injectable()
export class CoordinatedHttpCredentialService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly cookies:
      CoordinatedCredentialCookieService,
  ) {}

  parseRevision(value: unknown): bigint {
    if (
      typeof value !== 'string'
      || value.length === 0
      || value.length > 19
      || !/^(0|[1-9][0-9]*)$/.test(value)
    ) {
      throw new BadRequestException(
        'Invalid authentication context revision.',
      );
    }

    const revision = BigInt(value);

    if (revision > MAX_REVISION) {
      throw new BadRequestException(
        'Invalid authentication context revision.',
      );
    }

    return revision;
  }

  context(
    request: CookieRequest,
    cookieSlot: unknown,
    revision: unknown,
  ): OperationFenceProof['context'] {
    const expectedRevision =
      this.parseRevision(revision);

    if (!this.credentials.isValidCookieSlot(cookieSlot)) {
      throw new BadRequestException(
        'Invalid browser context identifier.',
      );
    }

    const credential = this.cookies.read(
      request,
      'context',
      cookieSlot,
    );

    if (credential === null) {
      throw new UnauthorizedException(
        'Authentication context credential required.',
      );
    }

    return Object.freeze({
      cookieSlot,
      credential,
      expectedRevision,
    });
  }

  operation(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    recoveryCookieSlot: unknown,
    expectedKind: OperationFenceProof['expectedKind'],
  ): OperationFenceProof {
    if (
      !this.credentials.isValidCookieSlot(recoveryCookieSlot)
      || contextSlot === recoveryCookieSlot
    ) {
      throw new BadRequestException(
        'Invalid operation identifier.',
      );
    }

    const context = this.context(
      request,
      contextSlot,
      revision,
    );

    const recoveryCredential = this.cookies.read(
      request,
      'operation',
      recoveryCookieSlot,
    );

    if (
      recoveryCredential === null
      || recoveryCredential === context.credential
    ) {
      throw new UnauthorizedException(
        'Authentication operation credential required.',
      );
    }

    return Object.freeze({
      context,
      recoveryCookieSlot,
      recoveryCredential,
      expectedKind,
    });
  }

  refresh(
    request: CookieRequest,
    cookieSlot: unknown,
  ): Readonly<{
    cookieSlot: string;
    credential: string;
  }> {
    if (!this.credentials.isValidCookieSlot(cookieSlot)) {
      throw new BadRequestException(
        'Invalid refresh identifier.',
      );
    }

    const credential = this.cookies.read(
      request,
      'refresh',
      cookieSlot,
    );

    if (credential === null) {
      throw new UnauthorizedException(
        'Refresh credential required.',
      );
    }

    return Object.freeze({
      cookieSlot,
      credential,
    });
  }
}

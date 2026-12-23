import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  BrowserContextPersistenceService,
} from '../browser-context/browser-context-persistence.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  AuthOperationPersistenceService,
} from '../operation/auth-operation-persistence.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;
type CookieResponse = Pick<Response, 'cookie'>;

const PREPARABLE_KINDS = [
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
] as const;

type PreparableKind = typeof PREPARABLE_KINDS[number];

function isPreparableKind(
  kind: unknown,
): kind is PreparableKind {
  return PREPARABLE_KINDS.some(value => value === kind);
}

@Injectable()
export class CoordinatedHttpContextService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly contexts:
      BrowserContextPersistenceService,
    private readonly operations:
      AuthOperationPersistenceService,
    private readonly cookies:
      CoordinatedCredentialCookieService,
    private readonly proofs:
      CoordinatedHttpCredentialService,
  ) {}

  async prepareContext(response: CookieResponse) {
    const result = await this.contexts.prepare();

    this.cookies.set(
      response,
      'context',
      result.cookieSlot,
      result.credential,
      result.expiresAt,
    );

    return Object.freeze({
      contextSlot: result.cookieSlot,
      contextRevision: '0',
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  async confirmContext(
    request: CookieRequest,
    contextSlot: unknown,
  ) {
    if (!this.credentials.isValidCookieSlot(contextSlot)) {
      throw new BadRequestException(
        'Invalid browser context identifier.',
      );
    }

    const credential = this.cookies.read(
      request,
      'context',
      contextSlot,
    );

    if (credential === null) {
      throw new UnauthorizedException(
        'Authentication context credential required.',
      );
    }

    const result = await this.contexts.confirm(
      contextSlot,
      credential,
    );

    return Object.freeze({
      contextSlot: result.cookieSlot,
      contextRevision: result.revision.toString(),
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  async prepareOperation(
    request: CookieRequest,
    response: CookieResponse,
    contextSlot: unknown,
    revision: unknown,
    kind: PreparableKind,
  ) {
    if (!isPreparableKind(kind)) {
      throw new BadRequestException(
        'Unsupported authentication operation.',
      );
    }

    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    const result = await this.operations.prepare(
      proof,
      kind,
    );

    this.cookies.set(
      response,
      'operation',
      result.recoveryCookieSlot,
      result.recoveryCredential,
      result.expiresAt,
    );

    return Object.freeze({
      operationId: result.id,
      kind: result.kind,
      operationSlot: result.recoveryCookieSlot,
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  async prepareDurableOperation(
    request: CookieRequest,
    response: CookieResponse,
    contextSlot: unknown,
    revision: unknown,
    kind: unknown,
    requestId: unknown,
  ) {
    if (
      !isPreparableKind(kind) ||
      typeof requestId !== 'string' ||
      requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)
    ) {
      throw new BadRequestException(
        'Invalid authentication preparation request.',
      );
    }

    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    const result = await this.operations.prepareDurable(
      proof,
      kind,
      requestId,
    );

    this.cookies.set(
      response,
      'operation',
      result.recoveryCookieSlot,
      result.recoveryCredential,
      result.expiresAt,
    );

    return Object.freeze({
      requestId,
      operationId: result.id,
      kind: result.kind,
      operationSlot: result.recoveryCookieSlot,
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  async cancelPreparationRequest(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    kind: unknown,
    requestId: unknown,
  ) {
    if (
      !isPreparableKind(kind) ||
      typeof requestId !== 'string' ||
      requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)
    ) {
      throw new BadRequestException(
        'Invalid authentication preparation request.',
      );
    }

    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    const result =
      await this.operations.cancelDurablePreparation(
        proof,
        kind,
        requestId,
      );

    return Object.freeze({
      requestId: result.requestId,
      cancelled: result.cancelled,
    });
  }

  async preparationStatus(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    kind: unknown,
    requestId: unknown,
  ) {
    if (
      !isPreparableKind(kind) ||
      typeof requestId !== 'string' ||
      requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)
    ) {
      throw new BadRequestException(
        'Invalid authentication preparation request.',
      );
    }

    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    const result =
      await this.operations.durablePreparationStatus(
        proof,
        kind,
        requestId,
      );

    if (result.outcome === 'ABANDONABLE') {
      return Object.freeze({
        requestId: result.requestId,
        outcome: result.outcome,
        operationId: result.operationId,
        expiresAt: result.expiresAt.toISOString(),
      });
    }

    return Object.freeze({
      requestId: result.requestId,
      outcome: result.outcome,
    });
  }

  async abandonmentStatus(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
  ) {
    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    const result =
      await this.operations.findAbandonablePreparation(
        proof,
      );

    if (result === null) {
      return Object.freeze({
        outcome: 'NONE' as const,
      });
    }

    return Object.freeze({
      outcome: 'ABANDONABLE' as const,
      operationId: result.operationId,
      kind: result.kind,
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  async abandonOperation(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationId: unknown,
  ) {
    const proof = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    if (
      typeof operationId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        operationId,
      )
    ) {
      throw new BadRequestException(
        'Invalid authentication operation identifier.',
      );
    }

    const result =
      await this.operations.abandonPreparation(
        proof,
        operationId,
      );

    return Object.freeze({
      operationId: result.operationId,
      cancelled: result.cancelled,
    });
  }

  async confirmOperation(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    kind: PreparableKind | 'GOOGLE_ENROLLMENT',
  ) {
    if (
      !isPreparableKind(kind)
      && kind !== 'GOOGLE_ENROLLMENT'
    ) {
      throw new BadRequestException(
        'Unsupported authentication operation.',
      );
    }

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      kind,
    );

    const result =
      await this.operations.confirmCredential(
        proof.context,
        proof.recoveryCookieSlot,
        proof.recoveryCredential,
        proof.expectedKind,
      );

    return Object.freeze({
      operationId: result.id,
      confirmed: result.confirmed,
    });
  }
}

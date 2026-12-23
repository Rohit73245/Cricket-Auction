import { BadRequestException, Injectable } from '@nestjs/common';

import type { Request, Response } from 'express';

import { AuthOperationPersistenceService } from '../operation/auth-operation-persistence.service.js';

import { AuthLogoutStatusService } from '../operation/auth-logout-status.service.js';

import { CoordinatedCredentialCookieService } from '../cookies/coordinated-credential-cookie.service.js';

import { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';

import {
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AuthenticatedSessionService } from './authenticated-session.service.js';

import { CoordinatedDurableLogoutService } from '../session/coordinated-durable-logout.service.js';

import { RefreshTokenService } from '../session/refresh-token.service.js';

type CookieRequest = Pick<Request, 'headers' | 'cookies'>;
type CookieResponse = Pick<Response, 'cookie'>;

const KIND = 'SESSION_LOGOUT' as const;

@Injectable()
export class CoordinatedHttpLogoutService {
  constructor(
    private readonly operations: AuthOperationPersistenceService,
    private readonly outcomes: AuthLogoutStatusService,
    private readonly cookies: CoordinatedCredentialCookieService,
    private readonly proofs: CoordinatedHttpCredentialService,
    private readonly authentication: AuthenticatedSessionService,
    private readonly revocations: CoordinatedDurableLogoutService,
  ) {}

  private readonly refreshTokens = new RefreshTokenService();

  async execute(
    request: Pick<Request, 'headers' | 'cookies' | 'rawHeaders'>,
    response: Pick<
      Response,
      'clearCookie' | 'getHeader' | 'setHeader' | 'removeHeader'
    >,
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
      KIND,
    );

    let identity;
    let authorization: Parameters<
      CoordinatedDurableLogoutService['execute']
    >[2];

    try {
      identity = await this.authentication.verifyAccessIdentity(request);
      authorization = { kind: 'VERIFIED_ACCESS' };
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) {
        throw error;
      }

      identity =
        await this.authentication.verifyRestrictedLogoutIdentity(request);

      const refresh = this.proofs.refresh(request, refreshSlot);

      authorization = {
        kind: 'RESTRICTED_ACCESS',
        refreshHash: this.refreshTokens.hashPresentedToken(refresh.credential),
        refreshCookieSlot: refresh.cookieSlot,
      };
    }

    let previousCookieHeader: string | number | string[] | undefined;

    try {
      const existing = response.getHeader('Set-Cookie');
      previousCookieHeader = Array.isArray(existing) ? [...existing] : existing;
    } catch {
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    const result = await this.revocations.execute(
      {
        userId: identity.userId,
        sessionId: identity.sessionId,
      },
      proof,
      authorization,
      new Date(Date.now() + 30000),
    );

    try {
      this.cookies.clear(response, 'refresh', result.ownedRefreshCookieSlot);
    } catch {
      try {
        if (previousCookieHeader === undefined) {
          response.removeHeader('Set-Cookie');
        } else {
          response.setHeader('Set-Cookie', previousCookieHeader);
        }
      } catch {
        // Never expose response internals.
      }

      // Revocation is already committed. Recovery remains available.
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    return Object.freeze({
      operationId: result.operationId,
      contextRevision: result.contextRevision.toString(),
    });
  }

  /**
   * Dedicated cookie-bound recovery of an already-revoked
   * session. Never authenticates the account or revokes
   * an active session.
   */
  async recoverReloaded(
    request: CookieRequest,
    response: Pick<
      Response,
      'clearCookie' | 'getHeader' | 'setHeader' | 'removeHeader'
    >,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    operationId: unknown,
    refreshSlot: unknown,
  ) {
    const id = this.validateRequestId(operationId);

    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      KIND,
    );

    const refresh = this.proofs.refresh(
      request,
      refreshSlot,
    );

    const refreshHash = this.refreshTokens.hashPresentedToken(
      refresh.credential,
    );

    let previousCookieHeader: string | number | string[] | undefined;

    try {
      const existing = response.getHeader('Set-Cookie');
      previousCookieHeader = Array.isArray(existing)
        ? [...existing]
        : existing;
    } catch {
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    const result = await this.revocations.recoverReloadedRevokedLogout(
      proof,
      id,
      refreshHash,
      refresh.cookieSlot,
      new Date(Date.now() + 30000),
    );

    // Validate committed receipt before any cookie mutation.
    if (
      result.operationId !== id ||
      result.ownedRefreshCookieSlot !== refresh.cookieSlot ||
      typeof proof.context.expectedRevision !== 'bigint' ||
      result.contextRevision !== proof.context.expectedRevision + 1n
    ) {
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    try {
      this.cookies.clear(
        response,
        'refresh',
        result.ownedRefreshCookieSlot,
      );
    } catch {
      try {
        if (previousCookieHeader === undefined) {
          response.removeHeader('Set-Cookie');
        } else {
          response.setHeader('Set-Cookie', previousCookieHeader);
        }
      } catch {
        // Do not expose internal response state.
      }

      // Database commitment remains authoritative.
      // Existing logout status and acknowledgement recover it.
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    return Object.freeze({
      operationId: result.operationId,
      contextRevision: result.contextRevision.toString(),
    });
  }

  /**
   * No expired operation credential or bearer authentication.
   *
   * Missing retained refresh evidence cannot authorize
   * mutation. The transaction service accepts it only
   * for the exact already-resolved receipt.
   */
  async resolveExpired(
    request: CookieRequest,
    response: Pick<
      Response,
      'clearCookie' | 'getHeader' | 'setHeader' | 'removeHeader'
    >,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
    operationId: unknown,
    refreshSlot: unknown,
  ) {
    const id = this.validateRequestId(operationId);

    if (
      typeof operationSlot !== 'string' ||
      !/^[0-9a-f]{64}$/.test(operationSlot) ||
      typeof refreshSlot !== 'string' ||
      !/^[0-9a-f]{64}$/.test(refreshSlot) ||
      contextSlot === operationSlot ||
      contextSlot === refreshSlot ||
      operationSlot === refreshSlot
    ) {
      throw new BadRequestException(
        'Invalid logout recovery identifiers.',
      );
    }

    const context = this.proofs.context(
      request,
      contextSlot,
      revision,
    );

    if (
      typeof context.expectedRevision !== 'bigint' ||
      context.expectedRevision < 1n ||
      context.expectedRevision >= 9223372036854775807n
    ) {
      throw new BadRequestException(
        'Invalid authentication context revision.',
      );
    }

    // Reuse the existing cookie reader. Never extract
    // or authenticate the expired operation cookie.
    const credential = this.cookies.read(
      request,
      'refresh',
      refreshSlot,
    );

    const refreshHash = credential === null
      ? null
      : this.refreshTokens.hashPresentedToken(credential);

    let previousCookieHeader:
      string | number | string[] | undefined;

    try {
      const existing = response.getHeader('Set-Cookie');

      previousCookieHeader = Array.isArray(existing)
        ? [...existing]
        : existing;
    } catch {
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    const result = await this.revocations.resolveExpiredLogout(
      context,
      id,
      operationSlot,
      refreshHash,
      refreshSlot,
    );

    // No cookie mutation until the dedicated transaction
    // has returned its exact committed resolution receipt.
    if (
      !result ||
      result.operationId !== id ||
      result.contextRevision !== context.expectedRevision + 1n ||
      result.ownedRefreshCookieSlot !== refreshSlot
    ) {
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    try {
      this.cookies.clear(
        response,
        'refresh',
        refreshSlot,
      );
    } catch {
      try {
        if (previousCookieHeader === undefined) {
          response.removeHeader('Set-Cookie');
        } else {
          response.setHeader('Set-Cookie', previousCookieHeader);
        }
      } catch {
        // No response internals are exposed.
      }

      // Durable resolution is already committed.
      // Exact context-bound receipt replay remains available.
      throw new ServiceUnavailableException(
        'Authentication logout temporarily unavailable.',
      );
    }

    return Object.freeze({
      operationId: result.operationId,
      contextRevision: result.contextRevision.toString(),
    });
  }

  private validateRequestId(requestId: unknown): string {
    if (
      typeof requestId !== 'string' ||
      requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        requestId,
      )
    ) {
      throw new BadRequestException('Invalid logout preparation request.');
    }

    return requestId;
  }

  async preparationStatus(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    requestId: unknown,
  ) {
    const id = this.validateRequestId(requestId);
    const proof = this.proofs.context(request, contextSlot, revision);

    const result = await this.operations.durablePreparationStatus(
      proof,
      KIND,
      id,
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

  async cancelPreparation(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    requestId: unknown,
  ) {
    const id = this.validateRequestId(requestId);
    const proof = this.proofs.context(request, contextSlot, revision);

    const result = await this.operations.cancelDurablePreparation(
      proof,
      KIND,
      id,
    );

    return Object.freeze({
      requestId: result.requestId,
      cancelled: result.cancelled,
    });
  }

  async prepare(
    request: CookieRequest,
    response: CookieResponse,
    contextSlot: unknown,
    revision: unknown,
    requestId: unknown,
  ) {
    if (
      typeof requestId !== 'string' ||
      requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        requestId,
      )
    ) {
      throw new BadRequestException('Invalid logout preparation request.');
    }

    const proof = this.proofs.context(request, contextSlot, revision);

    const result = await this.operations.prepareDurable(proof, KIND, requestId);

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

  async confirm(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      KIND,
    );

    const result = await this.operations.confirmCredential(
      proof.context,
      proof.recoveryCookieSlot,
      proof.recoveryCredential,
      KIND,
    );

    return Object.freeze({
      operationId: result.id,
      confirmed: result.confirmed,
    });
  }

  async status(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      KIND,
    );

    const result = await this.outcomes.status(proof);

    return Object.freeze({
      operationId: result.operationId,
      outcome: result.outcome,
      originalRevision: result.originalRevision.toString(),
      contextRevision: result.contextRevision.toString(),
    });
  }

  async acknowledge(
    request: CookieRequest,
    contextSlot: unknown,
    revision: unknown,
    operationSlot: unknown,
  ) {
    const proof = this.proofs.operation(
      request,
      contextSlot,
      revision,
      operationSlot,
      KIND,
    );

    const result = await this.outcomes.acknowledge(proof);

    return Object.freeze({
      operationId: result.operationId,
      outcome: result.outcome,
      originalRevision: result.originalRevision.toString(),
      contextRevision: result.contextRevision.toString(),
      acknowledgedAt: result.acknowledgedAt.toISOString(),
    });
  }
}

import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  CoordinatedRefreshService,
} from '../session/coordinated-refresh.service.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  InternalCoordinatedLoginResult,
} from './coordinated-login-workflow.service.js';

import type {
  RestorationPredecessor,
} from '../session/coordinated-restoration-predecessor.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class CoordinatedRefreshWorkflowService {
  constructor(
    private readonly rotations: CoordinatedRefreshService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async refresh(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    signedEvidence: unknown,
  ): Promise<InternalCoordinatedLoginResult> {
    if (
      proof?.expectedKind !== 'SESSION_REFRESH' ||
      typeof signedEvidence !== 'string' ||
      signedEvidence.length === 0
    ) {
      throw unauthorized();
    }

    let identity: Awaited<
      ReturnType<AccessTokenService['verifyForRefresh']>
    >;

    try {
      identity = await this.accessTokens.verifyForRefresh(
        signedEvidence,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      throw unavailable();
    }

    return this.execute(
      () => this.rotations.refresh(
        token,
        cookieSlot,
        proof,
        {
          userId: identity.userId,
          sessionId: identity.sessionId,
        },
      ),
    );
  }

  async restore(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<InternalCoordinatedLoginResult> {
    if (proof?.expectedKind !== 'SESSION_RESTORE') {
      throw unauthorized();
    }

    return this.execute(
      () => this.rotations.restore(
        token,
        cookieSlot,
        proof,
      ),
    );
  }

  async restoreAcknowledgedLogin(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    predecessor: RestorationPredecessor,
  ): Promise<InternalCoordinatedLoginResult> {
    if (proof?.expectedKind !== 'SESSION_RESTORE') {
      throw unauthorized();
    }

    return this.execute(
      () => this.rotations.restoreAcknowledgedLogin(
        token,
        cookieSlot,
        proof,
        predecessor,
      ),
    );
  }

  private async execute(
    rotate: () => ReturnType<
      CoordinatedRefreshService['restore']
    >,
  ): Promise<InternalCoordinatedLoginResult> {
    let result: Awaited<
      ReturnType<CoordinatedRefreshService['restore']>
    >;

    try {
      result = await rotate();
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Authentication operation unavailable.',
        );
      }

      if (
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
      ) {
        throw new HttpException(
          'Too many authentication requests. Please try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      throw unavailable();
    }

    try {
      const session = result.session;

      const issued = await this.accessTokens.issue({
        userId: session.userId,
        sessionId: session.sessionId,
      });

      return Object.freeze({
        userId: session.userId,
        sessionId: session.sessionId,
        accessToken: issued.accessToken,
        tokenType: issued.tokenType,
        expiresIn: issued.expiresIn,
        refreshToken: session.refreshToken,
        sessionCreatedAt: session.createdAt,
        sessionExpiresAt: session.expiresAt,
        refreshCookieSlot: session.refreshCookieSlot,
        refreshGeneration: session.refreshGeneration,
        contextRevision: result.contextRevision,
      });
    } catch {
      // Rotation has already committed.
      // Preserve the durable operation outcome.
      // Do not independently revoke or rotate again.
      throw unavailable();
    }
  }
}

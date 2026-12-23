import {
  revokeLockedCoordinatedReplay,
} from './coordinated-refresh-replay.policy.js';

import {
  commitLockedReplayOutcome,
} from '../operation/auth-refresh-replay-outcome.policy.js';

import {
  SessionRefreshRateLimitService,
} from '../rate-limit/session-refresh-rate-limit.service.js';

import {
  Injectable,
  HttpException,
  HttpStatus,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  beginLockedOperation,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  configureSessionTransaction,
  identifyRefreshToken,
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import {
  isRefreshCookieSlot,
  verifyLockedRefreshBinding,
} from './coordinated-refresh-binding.policy.js';

import {
  completeLockedRefreshRotation,
} from './coordinated-refresh-transaction.policy.js';

import type {
  CoordinatedRefreshResult,
} from './coordinated-refresh-transaction.policy.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  verifyLockedRestorationPredecessor,
  validateRestorationPredecessor,
  type RestorationPredecessor,
} from './coordinated-restoration-predecessor.policy.js';

interface ExpectedSession {
  readonly userId: string;
  readonly sessionId: string;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

@Injectable()
export class CoordinatedRefreshService {
  private readonly contextCredentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly refreshLimiter: SessionRefreshRateLimitService,
  ) {}

  /**
   * Internal entry point only.
   *
   * Expected user/session identifiers must originate
   * from verified signed session evidence, never from
   * untrusted request-body identifiers.
   */
  async refresh(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    expected: ExpectedSession,
  ): Promise<CoordinatedRefreshResult> {
    if (
      proof?.expectedKind !== 'SESSION_REFRESH' ||
      !expected ||
      !isValidUserId(expected.userId) ||
      !isValidUserId(expected.sessionId)
    ) {
      throw unauthorized();
    }

    return this.rotateCurrent(
      token,
      cookieSlot,
      proof,
      Object.freeze({
        userId: expected.userId.toLowerCase(),
        sessionId: expected.sessionId.toLowerCase(),
      }),
    );
  }

  async restore(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
  ): Promise<CoordinatedRefreshResult> {
    if (proof?.expectedKind !== 'SESSION_RESTORE') {
      throw unauthorized();
    }

    return this.rotateCurrent(
      token,
      cookieSlot,
      proof,
      null,
    );
  }

  async restoreAcknowledgedLogin(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    predecessor: RestorationPredecessor,
  ): Promise<CoordinatedRefreshResult> {
    if (proof?.expectedKind !== 'SESSION_RESTORE') {
      throw unauthorized();
    }

    const identity =
      validateRestorationPredecessor(predecessor);

    return this.rotateCurrent(
      token,
      cookieSlot,
      proof,
      identity,
      identity,
    );
  }

  private async rotateCurrent(
    token: unknown,
    cookieSlot: unknown,
    proof: OperationFenceProof,
    expected: ExpectedSession | null,
    predecessor?: RestorationPredecessor,
  ): Promise<CoordinatedRefreshResult> {
    if (
      !isCanonicalRefreshToken(token) ||
      !isRefreshCookieSlot(cookieSlot)
    ) {
      throw unauthorized();
    }

    const hash =
      this.refreshTokens.hashPresentedToken(token);

    if (!isCanonicalRefreshTokenHash(hash)) {
      throw unauthorized();
    }

    try {
      const outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const fence = await beginLockedOperation(
            tx,
            this.contextCredentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (predecessor) {
            await verifyLockedRestorationPredecessor(
              tx,
              fence,
              predecessor,
            );
          }

          const identified =
            await identifyRefreshToken(tx, hash);

          if (!identified) {
            throw unauthorized();
          }

          if (
            expected &&
            (
              identified.userId !== expected.userId ||
              identified.sessionId !== expected.sessionId
            )
          ) {
            throw unauthorized();
          }

          const userLocked = await lockSessionUser(
            tx,
            identified.userId,
          );

          if (!userLocked) {
            throw unauthorized();
          }

          const sessionLocked = await lockAuthSession(
            tx,
            identified.userId,
            identified.sessionId,
          );

          if (!sessionLocked) {
            throw unauthorized();
          }

          const binding =
            await verifyLockedRefreshBinding(
              tx,
              fence,
              identified.userId,
              identified.sessionId,
              hash,
              cookieSlot,
            );

          if (
            predecessor &&
            (
              binding.source !== 'CURRENT' ||
              binding.currentGeneration !== 0n
            )
          ) {
            throw unauthorized();
          }

          const clock = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          `;

          const now = clock[0]?.now;

          if (
            clock.length !== 1 ||
            !(now instanceof Date) ||
            !Number.isFinite(now.getTime())
          ) {
            throw conflict();
          }

          const checked =
            await revalidateLockedSession(
              tx,
              identified.userId,
              identified.sessionId,
              hash,
              now.getTime(),
            );

          if (checked.kind === 'INVALID') {
            throw unauthorized();
          }

          if (
            (binding.source === 'CURRENT') !==
            (checked.kind === 'CURRENT')
          ) {
            throw unauthorized();
          }

          if (
            checked.kind === 'CURRENT' ||
            checked.kind === 'DUPLICATE'
          ) {
            await this.refreshLimiter.assertAllowed(
              checked.session.sessionId,
            );
          }

          if (checked.kind === 'DUPLICATE') {
            throw conflict();
          }

          if (checked.kind === 'REPLAY') {
            const evidence =
              await revokeLockedCoordinatedReplay(
                tx,
                fence,
                checked.session,
                hash,
                cookieSlot,
              );

            await commitLockedReplayOutcome(
              tx,
              fence,
              evidence,
            );

            // Return normally so revocation commits.
            // Authentication is rejected after commit.
            return null;
          }

          if (checked.kind !== 'CURRENT') {
            throw unauthorized();
          }

          return completeLockedRefreshRotation(
            tx,
            this.refreshTokens,
            fence,
            checked.session,
            hash,
            cookieSlot,
          );
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      // The transaction has committed successfully.
      // Replay revocation must never return credentials.
      if (outcome === null) {
        throw unauthorized();
      }

      return outcome;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw conflict();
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

      throw new ServiceUnavailableException(
        'Authentication refresh temporarily unavailable.',
      );
    }
  }
}

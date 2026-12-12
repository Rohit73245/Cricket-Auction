import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  revokeLockedSession,
} from './session-revocation.policy.js';

import {
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  identifyRefreshToken,
} from './session-transaction.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import type {
  SingleSessionRevocationOutcome,
} from './session-revocation.policy.js';

import {
  revokeAccountSessionsLocked,
} from './session-account-revocation.policy.js';

import type {
  AccountSessionRevocationOutcome,
} from './session-account-revocation.policy.js';

function isAccountRevocationOutcome(
  value: unknown,
): value is AccountSessionRevocationOutcome {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const result = value as Record<string, unknown>;

  return (
    result.kind === 'ACCOUNT_SESSIONS_REVOKED' &&
    typeof result.revokedCount === 'number' &&
    Number.isSafeInteger(result.revokedCount) &&
    result.revokedCount >= 0
  );
}

function invalidCredentials(): UnauthorizedException {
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
export class SessionRevocationService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Revoke one session belonging to the authenticated
   * account.
   *
   * The caller must obtain trusted identifiers from
   * verified authentication credentials.
   *
   * Expired sessions may be revoked.
   * Repeated revocation preserves the original timestamp.
   *
   * This method does not modify auction participation,
   * account credentials or other sessions.
   */
  async revokeSession(
    userId: unknown,
    sessionId: unknown,
  ): Promise<SingleSessionRevocationOutcome> {
    if (
      !isValidUserId(userId) ||
      !isValidUserId(sessionId)
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedSessionId = sessionId.toLowerCase();

    let outcome: SingleSessionRevocationOutcome | null;

    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const userLocked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (userLocked === false) {
            return null;
          }

          if (userLocked !== true) {
            throw unavailable();
          }

          const sessionLocked = await lockAuthSession(
            tx,
            normalizedUserId,
            normalizedSessionId,
          );

          if (sessionLocked === false) {
            return null;
          }

          if (sessionLocked !== true) {
            throw unavailable();
          }

          const result = await revokeLockedSession(
            tx,
            normalizedUserId,
            normalizedSessionId,
          );

          if (
            !result ||
            (
              result.kind !== 'REVOKED' &&
              result.kind !== 'ALREADY_REVOKED'
            )
          ) {
            throw unavailable();
          }

          return Object.freeze({
            kind: result.kind,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    if (
      !outcome ||
      (
        outcome.kind !== 'REVOKED' &&
        outcome.kind !== 'ALREADY_REVOKED'
      )
    ) {
      throw unavailable();
    }

    // Report success only after the transaction commits.
    return Object.freeze({
      kind: outcome.kind,
    });
  }

  /**
   * Restricted logout authorization.
   *
   * The caller must obtain the user and session identifiers
   * from a verified signed access token and the hash from
   * the presented refresh credential.
   *
   * Only a current refresh credential belonging to the
   * same active session authorizes this operation.
   *
   * Historical credentials never authorize revocation here.
   * No refresh rotation or replay mutation is performed.
   */
  async revokeSessionWithCurrentRefreshHash(
    userId: unknown,
    sessionId: unknown,
    presentedHash: unknown,
  ): Promise<SingleSessionRevocationOutcome> {
    if (
      !isValidUserId(userId) ||
      !isValidUserId(sessionId) ||
      !isCanonicalRefreshTokenHash(presentedHash)
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedSessionId = sessionId.toLowerCase();

    let outcome: SingleSessionRevocationOutcome | null;

    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const userLocked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (userLocked === false) {
            return null;
          }

          if (userLocked !== true) {
            throw unavailable();
          }

          const sessionLocked = await lockAuthSession(
            tx,
            normalizedUserId,
            normalizedSessionId,
          );

          if (sessionLocked === false) {
            return null;
          }

          if (sessionLocked !== true) {
            throw unavailable();
          }

          // Identify only after acquiring both row locks.
          const identified = await identifyRefreshToken(
            tx,
            presentedHash,
          );

          if (
            !identified ||
            identified.source !== 'CURRENT' ||
            identified.userId !== normalizedUserId ||
            identified.sessionId !== normalizedSessionId
          ) {
            return null;
          }

          // Re-read locked state and reject inactive sessions.
          const validation = await revalidateLockedSession(
            tx,
            normalizedUserId,
            normalizedSessionId,
            presentedHash,
            Date.now(),
          );

          if (!validation) {
            throw unavailable();
          }

          if (
            validation.kind === 'INVALID' ||
            validation.kind === 'DUPLICATE' ||
            validation.kind === 'REPLAY'
          ) {
            return null;
          }

          if (
            validation.kind !== 'CURRENT' ||
            !validation.session ||
            validation.session.userId !== normalizedUserId ||
            validation.session.sessionId !== normalizedSessionId
          ) {
            throw unavailable();
          }

          // Recheck the absolute expiry immediately before
          // invoking the existing locked revocation helper.
          const nowMs = Date.now();

          if (
            !Number.isSafeInteger(nowMs) ||
            nowMs <= 0 ||
            nowMs > 8_640_000_000_000_000 ||
            !Number.isSafeInteger(
              validation.session.expiresAtMs,
            ) ||
            !Number.isSafeInteger(
              validation.session.lastUsedAtMs,
            ) ||
            nowMs < validation.session.lastUsedAtMs
          ) {
            throw unavailable();
          }

          if (nowMs >= validation.session.expiresAtMs) {
            return null;
          }

          const result = await revokeLockedSession(
            tx,
            normalizedUserId,
            normalizedSessionId,
            true,
          );

          if (result === null) {
            return null;
          }

          if (!result || result.kind !== 'REVOKED') {
            throw unavailable();
          }

          return Object.freeze({
            kind: 'REVOKED' as const,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    if (!outcome || outcome.kind !== 'REVOKED') {
      throw unavailable();
    }

    // Success is reported only after transaction commit.
    return Object.freeze({
      kind: 'REVOKED' as const,
    });
  }

  /**
   * Revoke all existing nonrevoked sessions belonging
   * to the authenticated account.
   *
   * The User row lock serializes this operation with
   * session creation, rotation and single-session
   * revocation.
   *
   * A zero-count outcome is successful.
   *
   * Password-reset workflows must use the reusable
   * transaction helper instead of opening a nested
   * transaction through this method.
   */
  async revokeAllSessions(
    userId: unknown,
  ): Promise<AccountSessionRevocationOutcome> {
    if (!isValidUserId(userId)) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();

    let outcome: AccountSessionRevocationOutcome | null;

    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          const userLocked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (userLocked === false) {
            return null;
          }

          if (userLocked !== true) {
            throw unavailable();
          }

          const result = await revokeAccountSessionsLocked(
            tx,
            normalizedUserId,
          );

          if (!isAccountRevocationOutcome(result)) {
            throw unavailable();
          }

          return Object.freeze({
            kind: result.kind,
            revokedCount: result.revokedCount,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    if (!isAccountRevocationOutcome(outcome)) {
      throw unavailable();
    }

    return Object.freeze({
      kind: outcome.kind,
      revokedCount: outcome.revokedCount,
    });
  }
}

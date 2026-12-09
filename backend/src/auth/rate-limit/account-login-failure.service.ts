import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  createAccountLoginThrottleKey,
  getLoginFailureExpiry,
  getLoginReservationExpiry,
  isLoginReservationActive,
} from './account-login-rate-limit.policy.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  configureAccountLoginTransaction,
  isValidLoginFailureSequence,
  lockAccountLoginThrottle,
  nextLoginFailureSequence,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

export type AccountLoginFailureResult =
  | Readonly<{
      status: 'RECORDED';
    }>
  | Readonly<{
      status: 'ALREADY_RECORDED';
    }>
  | Readonly<{
      status: 'RESERVATION_NOT_FOUND';
    }>
  | Readonly<{
      status: 'RESERVATION_EXPIRED';
    }>;

const RECORDED_RESULT = Object.freeze({
  status: 'RECORDED',
} as const);

const ALREADY_RECORDED_RESULT = Object.freeze({
  status: 'ALREADY_RECORDED',
} as const);

const NOT_FOUND_RESULT = Object.freeze({
  status: 'RESERVATION_NOT_FOUND',
} as const);

const EXPIRED_RESULT = Object.freeze({
  status: 'RESERVATION_EXPIRED',
} as const);

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountLoginFailureService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal authentication workflow only.
   *
   * Record a confirmed credential failure against an
   * existing reservation belonging to the resolved User.
   *
   * Infrastructure errors must never call this method.
   * No new limiter parent or reservation is created here.
   *
   * All mutations coordinate through the limiter parent lock.
   * This transaction does not acquire a User lock.
   *
   * A failure and its sequence increment commit atomically.
   */
  async recordFailure(
    userId: unknown,
    reservationId: unknown,
  ): Promise<AccountLoginFailureResult> {
    if (
      !isValidUserId(userId) ||
      !isValidUserId(reservationId)
    ) {
      throw unavailable();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedReservationId =
      reservationId.toLowerCase();

    try {
      const throttleKey =
        createAccountLoginThrottleKey(normalizedUserId);

      return await this.prisma.$transaction(
        async (
          tx,
        ): Promise<AccountLoginFailureResult> => {
          await configureAccountLoginTransaction(tx);

          const throttle =
            await lockAccountLoginThrottle(
              tx,
              throttleKey,
            );

          if (throttle === null) {
            return NOT_FOUND_RESULT;
          }

          const now =
            await readAccountLoginDatabaseTime(tx);

          const attempt =
            await tx.authLoginAttempt.findFirst({
              where: {
                id: normalizedReservationId,
                throttleKey,
              },
              select: {
                id: true,
                throttleKey: true,
                status: true,
                createdAt: true,
                expiresAt: true,
                failedAt: true,
                failureSequence: true,
              },
            });

          if (attempt === null) {
            return NOT_FOUND_RESULT;
          }

          if (
            attempt.id !== normalizedReservationId ||
            attempt.throttleKey !== throttleKey ||
            !(attempt.createdAt instanceof Date) ||
            !(attempt.expiresAt instanceof Date) ||
            !Number.isSafeInteger(
              attempt.createdAt.getTime(),
            ) ||
            !Number.isSafeInteger(
              attempt.expiresAt.getTime(),
            )
          ) {
            throw unavailable();
          }

          const createdAt =
            attempt.createdAt.getTime();

          const currentTime = now.getTime();

          if (currentTime < createdAt) {
            throw unavailable();
          }

          if (attempt.status === 'FAILED') {
            if (
              !(attempt.failedAt instanceof Date) ||
              !Number.isSafeInteger(
                attempt.failedAt.getTime(),
              ) ||
              !isValidLoginFailureSequence(
                attempt.failureSequence,
              ) ||
              attempt.failureSequence === 0n ||
              attempt.failureSequence > throttle.sequence
            ) {
              throw unavailable();
            }

            const failedAt =
              attempt.failedAt.getTime();

            if (
              failedAt < createdAt ||
              failedAt >=
                getLoginReservationExpiry(
                  attempt.createdAt,
                ).getTime() ||
              failedAt > currentTime ||
              attempt.expiresAt.getTime() !==
                getLoginFailureExpiry(
                  attempt.failedAt,
                ).getTime()
            ) {
              throw unavailable();
            }

            // A duplicate never increments the sequence
            // or extends the original failure window.
            if (
              currentTime >= attempt.expiresAt.getTime()
            ) {
              return EXPIRED_RESULT;
            }

            return ALREADY_RECORDED_RESULT;
          }

          if (
            attempt.status !== 'RESERVED' ||
            attempt.failedAt !== null ||
            attempt.failureSequence !== null
          ) {
            throw unavailable();
          }

          if (
            !isLoginReservationActive(
              attempt.createdAt,
              attempt.expiresAt,
              now,
            )
          ) {
            return EXPIRED_RESULT;
          }

          const sequence =
            nextLoginFailureSequence(
              throttle.sequence,
            );

          const expiresAt =
            getLoginFailureExpiry(now);

          const parentUpdate =
            await tx.authLoginThrottle.updateMany({
              where: {
                key: throttleKey,
                sequence: throttle.sequence,
              },
              data: {
                sequence,
                updatedAt: now,
              },
            });

          if (parentUpdate.count !== 1) {
            throw unavailable();
          }

          const attemptUpdate =
            await tx.authLoginAttempt.updateMany({
              where: {
                id: normalizedReservationId,
                throttleKey,
                status: 'RESERVED',
                createdAt: attempt.createdAt,
                expiresAt: attempt.expiresAt,
                failedAt: null,
                failureSequence: null,
              },
              data: {
                status: 'FAILED',
                failedAt: now,
                failureSequence: sequence,
                expiresAt,
              },
            });

          if (attemptUpdate.count !== 1) {
            // Throwing also rolls back the parent increment.
            throw unavailable();
          }

          return RECORDED_RESULT;
        },
        ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      );
    } catch {
      // Never expose identifiers or database diagnostics.
      throw unavailable();
    }
  }
}

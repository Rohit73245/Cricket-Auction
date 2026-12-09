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
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

export type AccountLoginReleaseResult =
  | Readonly<{
      status: 'RELEASED';
    }>
  | Readonly<{
      status: 'RESERVATION_NOT_FOUND';
    }>
  | Readonly<{
      status: 'RESERVATION_EXPIRED';
    }>
  | Readonly<{
      status: 'ALREADY_RECORDED';
    }>;

const RELEASED_RESULT = Object.freeze({
  status: 'RELEASED',
} as const);

const NOT_FOUND_RESULT = Object.freeze({
  status: 'RESERVATION_NOT_FOUND',
} as const);

const EXPIRED_RESULT = Object.freeze({
  status: 'RESERVATION_EXPIRED',
} as const);

const ALREADY_RECORDED_RESULT = Object.freeze({
  status: 'ALREADY_RECORDED',
} as const);

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountLoginReleaseService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal authentication workflow only.
   *
   * Release an unused reservation when the operation
   * cannot legitimately be counted as a credential failure.
   *
   * Never delete a recorded failure or reset its sequence.
   * Never create a limiter parent or acquire a User lock.
   *
   * All mutations coordinate through the limiter parent lock.
   * Expired reservations are handled by normal expiry cleanup.
   *
   * A successful release is returned only after commit.
   */
  async releaseReservation(
    userId: unknown,
    reservationId: unknown,
  ): Promise<AccountLoginReleaseResult> {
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
        ): Promise<AccountLoginReleaseResult> => {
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

            // Release never removes a recorded failure,
            // even if its failure window has expired.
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

          const deleted =
            await tx.authLoginAttempt.deleteMany({
              where: {
                id: normalizedReservationId,
                throttleKey,
                status: 'RESERVED',
                createdAt: attempt.createdAt,
                expiresAt: attempt.expiresAt,
                failedAt: null,
                failureSequence: null,
              },
            });

          if (deleted.count !== 1) {
            throw unavailable();
          }

          return RELEASED_RESULT;
        },
        ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      );
    } catch {
      // Never expose account identifiers, reservation
      // identifiers or internal database diagnostics.
      throw unavailable();
    }
  }
}

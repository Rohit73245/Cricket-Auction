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
  lockSessionUser,
} from '../session/session-transaction.policy.js';

import {
  createAccountLoginThrottleKey,
  getLoginReservationExpiry,
  hasAccountLoginCapacity,
} from './account-login-rate-limit.policy.js';

import {
  ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
  configureAccountLoginTransaction,
  ensureAccountLoginThrottle,
  lockAccountLoginThrottle,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

export type AccountLoginReservationResult =
  | Readonly<{
      status: 'RESERVED';
      reservationId: string;
      userId: string;
      createdAt: string;
      expiresAt: string;
    }>
  | Readonly<{
      status: 'BLOCKED';
    }>
  | Readonly<{
      status: 'ACCOUNT_NOT_FOUND';
    }>;

const BLOCKED_RESULT = Object.freeze({
  status: 'BLOCKED',
} as const);

const ACCOUNT_NOT_FOUND_RESULT = Object.freeze({
  status: 'ACCOUNT_NOT_FOUND',
} as const);

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountLoginReservationService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal authentication workflow only.
   *
   * Accepts a resolved User UUID, never a raw login identifier.
   * Unknown identifiers must not reach this service.
   *
   * All capacity decisions occur under the limiter parent lock.
   * No password hashing or verification occurs in this transaction.
   *
   * The reservation is returned only after successful commit.
   */
  async reserve(
    userId: unknown,
  ): Promise<AccountLoginReservationResult> {
    if (!isValidUserId(userId)) {
      throw unavailable();
    }

    const normalizedUserId = userId.toLowerCase();

    try {
      const throttleKey =
        createAccountLoginThrottleKey(normalizedUserId);

      return await this.prisma.$transaction(
        async (
          tx,
        ): Promise<AccountLoginReservationResult> => {
          await configureAccountLoginTransaction(tx);

          // Maintain the global User-before-limiter lock order.
          const userLocked = await lockSessionUser(
            tx,
            normalizedUserId,
          );

          if (!userLocked) {
            return ACCOUNT_NOT_FOUND_RESULT;
          }

          await ensureAccountLoginThrottle(
            tx,
            throttleKey,
          );

          const throttle = await lockAccountLoginThrottle(
            tx,
            throttleKey,
          );

          if (throttle === null) {
            throw unavailable();
          }

          // Read time only after acquiring the limiter lock.
          const now = await readAccountLoginDatabaseTime(tx);

          // Expired reservations and failures no longer
          // consume capacity. The exact expiry is exclusive.
          const deleted = await tx.authLoginAttempt.deleteMany({
            where: {
              throttleKey,
              expiresAt: {
                lte: now,
              },
            },
          });

          if (
            !Number.isSafeInteger(deleted.count) ||
            deleted.count < 0
          ) {
            throw unavailable();
          }

          const activeFailures =
            await tx.authLoginAttempt.count({
              where: {
                throttleKey,
                status: 'FAILED',
                expiresAt: {
                  gt: now,
                },
              },
            });

          const activeReservations =
            await tx.authLoginAttempt.count({
              where: {
                throttleKey,
                status: 'RESERVED',
                expiresAt: {
                  gt: now,
                },
              },
            });

          if (
            !hasAccountLoginCapacity(
              activeFailures,
              activeReservations,
            )
          ) {
            // Do not create or extend an attempt when blocked.
            return BLOCKED_RESULT;
          }

          const expiresAt =
            getLoginReservationExpiry(now);

          const reservation =
            await tx.authLoginAttempt.create({
              data: {
                throttleKey,
                status: 'RESERVED',
                createdAt: now,
                expiresAt,
                failedAt: null,
                failureSequence: null,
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

          if (
            !isValidUserId(reservation.id) ||
            reservation.throttleKey !== throttleKey ||
            reservation.status !== 'RESERVED' ||
            reservation.createdAt.getTime() !== now.getTime() ||
            reservation.expiresAt.getTime() !== expiresAt.getTime() ||
            reservation.failedAt !== null ||
            reservation.failureSequence !== null
          ) {
            throw unavailable();
          }

          return Object.freeze({
            status: 'RESERVED',
            reservationId: reservation.id.toLowerCase(),
            userId: normalizedUserId,
            createdAt: reservation.createdAt.toISOString(),
            expiresAt: reservation.expiresAt.toISOString(),
          } as const);
        },
        ACCOUNT_LOGIN_TRANSACTION_OPTIONS,
      );
    } catch {
      // Do not expose database errors or account identifiers.
      throw unavailable();
    }
  }
}

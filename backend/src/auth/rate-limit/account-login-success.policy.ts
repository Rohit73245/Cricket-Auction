import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import {
  createAccountLoginThrottleKey,
  isLoginReservationActive,
} from './account-login-rate-limit.policy.js';

import {
  lockAccountLoginThrottle,
  readAccountLoginDatabaseTime,
} from './account-login-transaction.policy.js';

/**
 * Internal successful-password finalization helper.
 *
 * The caller must configure the transaction, acquire the
 * User row lock, and revalidate the verified password hash
 * before invoking this function.
 *
 * The caller must create the session in the same transaction.
 * A false result must prevent session creation.
 *
 * Never invoke this helper in an independent transaction.
 */
export async function consumeSuccessfulLoginReservation(
  tx: Prisma.TransactionClient,
  userId: unknown,
  reservationId: unknown,
): Promise<boolean> {
  if (
    !isValidUserId(userId)
    || !isValidUserId(reservationId)
  ) {
    throw new TypeError('Invalid login reservation identity.');
  }

  const normalizedUserId = userId.toLowerCase();
  const normalizedReservationId =
    reservationId.toLowerCase();

  const throttleKey =
    createAccountLoginThrottleKey(normalizedUserId);

  const parent = await lockAccountLoginThrottle(
    tx,
    throttleKey,
  );

  if (parent === null) {
    return false;
  }

  const now = await readAccountLoginDatabaseTime(tx);

  const attempt = await tx.authLoginAttempt.findFirst({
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
    return false;
  }

  if (
    attempt.id !== normalizedReservationId
    || attempt.throttleKey !== throttleKey
  ) {
    throw new Error('Invalid login reservation state.');
  }

  if (attempt.status === 'FAILED') {
    return false;
  }

  if (
    attempt.status !== 'RESERVED'
    || attempt.failedAt !== null
    || attempt.failureSequence !== null
    || !(attempt.createdAt instanceof Date)
    || !(attempt.expiresAt instanceof Date)
    || !(now instanceof Date)
    || !Number.isSafeInteger(attempt.createdAt.getTime())
    || !Number.isSafeInteger(attempt.expiresAt.getTime())
    || !Number.isSafeInteger(now.getTime())
    || now.getTime() < attempt.createdAt.getTime()
  ) {
    throw new Error('Invalid login reservation state.');
  }

  if (
    !isLoginReservationActive(
      attempt.createdAt,
      attempt.expiresAt,
      now,
    )
  ) {
    return false;
  }

  const deleted = await tx.authLoginAttempt.deleteMany({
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
    throw new Error('Login reservation consumption failed.');
  }

  return true;
}

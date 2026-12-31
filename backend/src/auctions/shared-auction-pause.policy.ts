import { ConflictException } from '@nestjs/common';

const MAX_DATE_MS = 8_640_000_000_000_000;

function timestamp(value: Date): number {
  if (!(value instanceof Date)) {
    throw new ConflictException('Invalid auction timer timestamp.');
  }

  const result = value.getTime();

  if (!Number.isSafeInteger(result)) {
    throw new ConflictException('Invalid auction timer timestamp.');
  }

  return result;
}

/**
 * Capture the exact remaining duration at the locked pause instant.
 * An already expired timer must be resolved by the normal engine.
 */
export function captureAuctionPauseRemainingMs(
  deadline: Date,
  pausedAt: Date,
): number {
  const remainingMs = timestamp(deadline) - timestamp(pausedAt);

  if (
    !Number.isSafeInteger(remainingMs) ||
    remainingMs <= 0
  ) {
    throw new ConflictException(
      'Cannot pause an expired or invalid auction timer.',
    );
  }

  return remainingMs;
}

/**
 * Reconstruct the deadline without charging time spent paused.
 * The caller must provide the persisted remaining duration.
 */
export function restoreAuctionPauseDeadline(
  remainingMs: number,
  resumedAt: Date,
): Date {
  const now = timestamp(resumedAt);

  if (
    !Number.isSafeInteger(remainingMs) ||
    remainingMs <= 0
  ) {
    throw new ConflictException(
      'Invalid persisted auction pause duration.',
    );
  }

  const deadline = now + remainingMs;

  if (
    !Number.isSafeInteger(deadline) ||
    Math.abs(deadline) > MAX_DATE_MS
  ) {
    throw new ConflictException(
      'Invalid restored auction timer deadline.',
    );
  }

  return new Date(deadline);
}

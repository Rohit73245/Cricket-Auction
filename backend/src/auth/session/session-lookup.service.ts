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

export type ActiveSessionMetadata = Readonly<{
  sessionId: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
}>;

const MAX_DATE_TIMESTAMP_MS =
  8_640_000_000_000_000;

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

function isValidTimestamp(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_DATE_TIMESTAMP_MS
  );
}

function readTimestamp(value: unknown): number {
  if (!(value instanceof Date)) {
    throw unavailable();
  }

  const timestamp = value.getTime();

  if (!isValidTimestamp(timestamp)) {
    throw unavailable();
  }

  return timestamp;
}

@Injectable()
export class SessionLookupService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal authenticated-session lookup.
   *
   * The caller must first verify the authentication
   * credential and obtain its trusted user/session IDs.
   *
   * This operation is read-only and establishes session
   * validity at the time of checking. It does not grant
   * auction permissions or guarantee continued validity
   * throughout a subsequent transaction.
   */
  async findActiveSession(
    userId: unknown,
    sessionId: unknown,
  ): Promise<ActiveSessionMetadata> {
    if (
      !isValidUserId(userId) ||
      !isValidUserId(sessionId)
    ) {
      throw invalidCredentials();
    }

    const normalizedUserId = userId.toLowerCase();
    const normalizedSessionId = sessionId.toLowerCase();

    let outcome: ActiveSessionMetadata | null;

    try {
      const session =
        await this.prisma.authSession.findUnique({
          where: {
            id: normalizedSessionId,
            userId: normalizedUserId,
          },
          select: {
            id: true,
            userId: true,
            createdAt: true,
            expiresAt: true,
            lastUsedAt: true,
            updatedAt: true,
            revokedAt: true,
          },
        });

      if (
        session === null ||
        session.id !== normalizedSessionId ||
        session.userId !== normalizedUserId
      ) {
        outcome = null;
      } else {
        const createdAtMs =
          readTimestamp(session.createdAt);

        const expiresAtMs =
          readTimestamp(session.expiresAt);

        const lastUsedAtMs =
          readTimestamp(session.lastUsedAt);

        const updatedAtMs =
          readTimestamp(session.updatedAt);

        const nowMs = Date.now();

        if (
          !isValidTimestamp(nowMs) ||
          expiresAtMs <= createdAtMs ||
          lastUsedAtMs < createdAtMs ||
          lastUsedAtMs >= expiresAtMs ||
          updatedAtMs < lastUsedAtMs ||
          createdAtMs > nowMs ||
          lastUsedAtMs > nowMs ||
          updatedAtMs > nowMs
        ) {
          throw unavailable();
        }

        if (session.revokedAt !== null) {
          const revokedAtMs =
            readTimestamp(session.revokedAt);

          if (
            revokedAtMs < lastUsedAtMs ||
            revokedAtMs > updatedAtMs ||
            revokedAtMs > nowMs
          ) {
            throw unavailable();
          }

          outcome = null;
        } else if (expiresAtMs <= nowMs) {
          outcome = null;
        } else {
          outcome = Object.freeze({
            sessionId: normalizedSessionId,
            userId: normalizedUserId,
            createdAt: new Date(
              createdAtMs,
            ).toISOString(),
            expiresAt: new Date(
              expiresAtMs,
            ).toISOString(),
            lastUsedAt: new Date(
              lastUsedAtMs,
            ).toISOString(),
          });
        }
      }
    } catch {
      throw unavailable();
    }

    if (outcome === null) {
      throw invalidCredentials();
    }

    return outcome;
  }
}

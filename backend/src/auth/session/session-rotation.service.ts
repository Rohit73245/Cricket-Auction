import {
  isLockedLegacyRefreshSession,
} from './legacy-refresh-isolation.policy.js';

import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import type {
  CreatedSessionCredentials,
} from './session-creation.service.js';

import {
  configureSessionTransaction,
  identifyRefreshToken,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import {
  revalidateLockedSession,
} from './session-revalidation.policy.js';

import {
  replaceLockedRefreshToken,
} from './session-rotation-mutation.policy.js';

import {
  revokeLockedReplaySession,
} from './session-replay-revocation.policy.js';

import {
  SessionRefreshRateLimitService,
} from '../rate-limit/session-refresh-rate-limit.service.js';

type ExpectedSessionIdentity = Readonly<{
  userId: string;
  sessionId: string;
}>;

type RotationOutcome =
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{ kind: 'DUPLICATE' }>
  | Readonly<{ kind: 'RATE_LIMITED' }>
  | Readonly<{ kind: 'REPLAY_REVOKED' }>
  | Readonly<{
      kind: 'ROTATED';
      credentials: CreatedSessionCredentials;
    }>;

const INVALID = Object.freeze({
  kind: 'INVALID',
} as const);

const DUPLICATE = Object.freeze({
  kind: 'DUPLICATE',
} as const);

const RATE_LIMITED = Object.freeze({
  kind: 'RATE_LIMITED',
} as const);

const REPLAY_REVOKED = Object.freeze({
  kind: 'REPLAY_REVOKED',
} as const);

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication credentials.',
  );
}

function duplicateRefresh(): ConflictException {
  return new ConflictException(
    'Refresh request already processed.',
  );
}

function rateLimited(): HttpException {
  return new HttpException(
    'Too many authentication requests. Please try again later.',
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw unavailable();
  }

  const ownKeys = Reflect.ownKeys(value);

  if (
    ownKeys.length !== keys.length ||
    !keys.every((key) => ownKeys.includes(key))
  ) {
    throw unavailable();
  }

  const result: Record<string, unknown> =
    Object.create(null);

  for (const key of keys) {
    const descriptor =
      Object.getOwnPropertyDescriptor(value, key);

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
      throw unavailable();
    }

    result[key] = descriptor.value;
  }

  return result;
}

function canonicalTimestamp(value: unknown): number {
  if (typeof value !== 'string') {
    throw unavailable();
  }

  const timestamp = Date.parse(value);

  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    new Date(timestamp).toISOString() !== value
  ) {
    throw unavailable();
  }

  return timestamp;
}

function validateRotationOutcome(
  value: unknown,
  presentedToken: unknown,
  session?: LockedSessionSnapshot,
): RotationOutcome {
  if (
    value === null ||
    typeof value !== 'object'
  ) {
    throw unavailable();
  }

  const kindDescriptor =
    Object.getOwnPropertyDescriptor(value, 'kind');

  if (
    !kindDescriptor ||
    !('value' in kindDescriptor)
  ) {
    throw unavailable();
  }

  const kind: unknown = kindDescriptor.value;

  if (
    kind === 'INVALID' ||
    kind === 'DUPLICATE' ||
    kind === 'REPLAY_REVOKED'
  ) {
    exactRecord(value, ['kind']);

    if (session && kind !== 'INVALID') {
      throw unavailable();
    }

    return kind === 'INVALID'
      ? INVALID
      : kind === 'DUPLICATE'
        ? DUPLICATE
        : REPLAY_REVOKED;
  }

  if (kind === 'RATE_LIMITED') {
    exactRecord(value, ['kind']);

    if (session) {
      throw unavailable();
    }

    return RATE_LIMITED;
  }

  if (kind !== 'ROTATED') {
    throw unavailable();
  }

  const outcome = exactRecord(
    value,
    ['kind', 'credentials'],
  );

  const credentials = exactRecord(
    outcome.credentials,
    [
      'sessionId',
      'userId',
      'refreshToken',
      'createdAt',
      'expiresAt',
    ],
  );

  const {
    sessionId,
    userId,
    refreshToken,
    createdAt,
    expiresAt,
  } = credentials;

  if (
    !isValidUserId(sessionId) ||
    !isValidUserId(userId) ||
    sessionId !== sessionId.toLowerCase() ||
    userId !== userId.toLowerCase() ||
    !isCanonicalRefreshToken(refreshToken) ||
    refreshToken === presentedToken ||
    typeof createdAt !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    throw unavailable();
  }

  const createdAtMs = canonicalTimestamp(createdAt);
  const expiresAtMs = canonicalTimestamp(expiresAt);

  if (
    expiresAtMs <= createdAtMs ||
    (
      session &&
      (
        sessionId !== session.sessionId ||
        userId !== session.userId ||
        createdAtMs !== session.createdAtMs ||
        expiresAtMs !== session.expiresAtMs
      )
    )
  ) {
    throw unavailable();
  }

  return Object.freeze({
    kind: 'ROTATED',
    credentials: Object.freeze({
      sessionId,
      userId,
      refreshToken,
      createdAt,
      expiresAt,
    }),
  });
}

@Injectable()
export class SessionRotationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly refreshLimiter: SessionRefreshRateLimitService,
  ) {}

  /**
   * Internal refresh-token workflow.
   *
   * All database mutations occur inside one transaction.
   * Credentials are returned only after successful commit.
   *
   * Replay revocation must commit before authentication
   * rejection is returned to the caller.
   *
   * This service does not issue access tokens, set cookies,
   * grant permissions or modify auction participation.
   *
   * Never serialize returned credentials directly into
   * an HTTP response.
   */
  async rotate(
    presentedToken: unknown,
  ): Promise<CreatedSessionCredentials> {
    return this.rotateInternal(presentedToken);
  }

  /**
   * Refresh an established session.
   *
   * The expected identity must originate from verified
   * signed access-token evidence at the trusted caller.
   *
   * This method does not verify JWTs or authorize
   * protected resource access.
   */
  async rotateBound(
    presentedToken: unknown,
    expectedUserId: unknown,
    expectedSessionId: unknown,
  ): Promise<CreatedSessionCredentials> {
    if (
      !isValidUserId(expectedUserId) ||
      !isValidUserId(expectedSessionId)
    ) {
      throw invalidCredentials();
    }

    const expected = Object.freeze({
      userId: expectedUserId.toLowerCase(),
      sessionId: expectedSessionId.toLowerCase(),
    });

    return this.rotateInternal(
      presentedToken,
      expected,
    );
  }

  private async rotateInternal(
    presentedToken: unknown,
    expected?: ExpectedSessionIdentity,
  ): Promise<CreatedSessionCredentials> {
    let validToken: boolean;

    try {
      validToken = isCanonicalRefreshToken(
        presentedToken,
      );
    } catch {
      throw unavailable();
    }

    if (!validToken) {
      throw invalidCredentials();
    }

    let outcome: RotationOutcome;

    try {
      const presentedHash =
        this.refreshTokens.hashPresentedToken(
          presentedToken,
        );

      if (
        !isCanonicalRefreshTokenHash(presentedHash)
      ) {
        throw unavailable();
      }

      outcome = await this.prisma.$transaction(
        async (tx): Promise<RotationOutcome> => {
          await configureSessionTransaction(tx);

          const identified =
            await identifyRefreshToken(
              tx,
              presentedHash,
            );

          if (identified === null) {
            return INVALID;
          }

          // Reject unrelated credentials before acquiring
          // their session locks or consuming their allowance.
          if (
            expected &&
            (
              identified.userId !== expected.userId ||
              identified.sessionId !== expected.sessionId
            )
          ) {
            return INVALID;
          }

          // Global lock order:
          // User -> AuthSession -> candidate hash.
          const userLocked = await lockSessionUser(
            tx,
            identified.userId,
          );

          if (!userLocked) {
            return INVALID;
          }

          const sessionLocked =
            await lockAuthSession(
              tx,
              identified.userId,
              identified.sessionId,
            );

          if (!sessionLocked) {
            return INVALID;
          }

          if (
            !(await isLockedLegacyRefreshSession(
              tx,
              identified.userId,
              identified.sessionId,
            ))
          ) {
            return INVALID;
          }

          // Initial identification is provisional.
          // Re-read token ownership after acquiring locks.
          const checked =
            await revalidateLockedSession(
              tx,
              identified.userId,
              identified.sessionId,
              presentedHash,
              Date.now(),
            );

          // Enforce the expected identity again using
          // the session snapshot obtained under database locks.
          // This must precede rate limiting, rotation and
          // historical credential replay revocation.
          if (
            expected &&
            (
              checked.kind === 'CURRENT' ||
              checked.kind === 'DUPLICATE' ||
              checked.kind === 'REPLAY'
            ) &&
            (
              checked.session.userId !== expected.userId ||
              checked.session.sessionId !== expected.sessionId
            )
          ) {
            return INVALID;
          }

          // Count only revalidated current or duplicate
          // credentials. Known replay revocation must proceed
          // independently of the session request allowance.
          if (
            checked.kind === 'CURRENT' ||
            checked.kind === 'DUPLICATE'
          ) {
            try {
              await this.refreshLimiter.assertAllowed(
                checked.session.sessionId,
              );
            } catch (error) {
              if (
                error instanceof HttpException &&
                error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
              ) {
                return RATE_LIMITED;
              }

              throw unavailable();
            }
          }

          switch (checked.kind) {
            case 'INVALID':
              return INVALID;

            case 'DUPLICATE':
              return DUPLICATE;

            case 'CURRENT':
              return validateRotationOutcome(
                await replaceLockedRefreshToken(
                  tx,
                  this.refreshTokens,
                  checked.session,
                  presentedHash,
                ),
                presentedToken,
                checked.session,
              );

            case 'REPLAY': {
              const revoked =
                await revokeLockedReplaySession(
                  tx,
                  checked.session,
                  presentedHash,
                );

              switch (revoked.kind) {
                case 'INVALID':
                  return INVALID;

                case 'DUPLICATE':
                  return DUPLICATE;

                case 'REVOKED':
                  // Return an outcome rather than throwing.
                  // Throwing here would roll back revocation.
                  return REPLAY_REVOKED;

                default:
                  throw unavailable();
              }
            }

            default:
              throw unavailable();
          }
        },
        SESSION_TRANSACTION_OPTIONS,
      );

      // Validate the committed result before mapping
      // authentication outcomes outside this block.
      outcome = validateRotationOutcome(
        outcome,
        presentedToken,
      );

      // Never return credentials for a different session,
      // even if a committed result is unexpectedly malformed.
      if (
        expected &&
        outcome.kind === 'ROTATED' &&
        (
          outcome.credentials.userId !== expected.userId ||
          outcome.credentials.sessionId !== expected.sessionId
        )
      ) {
        throw unavailable();
      }
    } catch {
      // Includes cryptographic, database, lock,
      // integrity, transaction and commit failures.
      // Never expose underlying error details.
      throw unavailable();
    }

    // Transaction successfully committed.
    // Map authentication outcomes outside the transaction.
    switch (outcome.kind) {
      case 'ROTATED':
        return outcome.credentials;

      case 'INVALID':
      case 'REPLAY_REVOKED':
        throw invalidCredentials();

      case 'DUPLICATE':
        throw duplicateRefresh();

      case 'RATE_LIMITED':
        throw rateLimited();

      default:
        throw unavailable();
    }
  }
}

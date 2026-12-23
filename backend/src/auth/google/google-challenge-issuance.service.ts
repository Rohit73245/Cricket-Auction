import { randomBytes } from 'node:crypto';

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  beginLockedOperation,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from '../operation/auth-operation-mutation-boundary.policy.js';

import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  GOOGLE_CHALLENGE_SECRET_POLICY,
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  createGoogleChallengeTiming,
  googleChallengeCookieMaxAge,
  type GoogleChallengeTiming,
} from './google-challenge-timing.policy.js';

export type IssuedGoogleChallenge = Readonly<{
  nonce: string;
  browserBinding: string;
  expiresAt: string;
  timing: GoogleChallengeTiming;
}>;

export type CoordinatedIssuedGoogleChallenge = Readonly<
  IssuedGoogleChallenge & {
    operationId: string;
    cookieSlot: string;
  }
>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Google authentication is temporarily unavailable.',
  );
}


async function readDatabaseTime(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const rows = await tx.$queryRaw<
    Array<{ epochMs: bigint }>
  >`
    SELECT floor(
      extract(epoch FROM clock_timestamp()) * 1000
    )::bigint AS "epochMs"
  `;

  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    typeof rows[0]?.epochMs !== 'bigint'
  ) {
    throw unavailable();
  }

  const milliseconds = Number(rows[0].epochMs);

  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds <= 0
  ) {
    throw unavailable();
  }

  const result = new Date(milliseconds);

  if (result.getTime() !== milliseconds) {
    throw unavailable();
  }

  return result;
}

/**
 * Persists a short-lived Google authentication challenge.
 *
 * Only hashes are stored in PostgreSQL.
 * Raw secrets are returned internally after persistence.
 *
 * The caller must enforce configuration, request rate limits,
 * trusted origin and protected browser-binding cookie delivery.
 *
 * This service does not authenticate accounts or consume
 * challenges.
 */
@Injectable()
export class GoogleChallengeIssuanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  async issue(): Promise<IssuedGoogleChallenge> {
    try {
      const generated = this.secrets.generate();

      const persisted = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const createdAt = await readDatabaseTime(tx);

          const expiry = new Date(
            createdAt.getTime() +
              GOOGLE_CHALLENGE_SECRET_POLICY.ttlSeconds * 1000,
          );

          if (!Number.isFinite(expiry.getTime())) {
            throw unavailable();
          }

          await tx.authGoogleChallenge.create({
            data: {
              nonceHash: generated.nonceHash,
              browserBindingHash:
                generated.browserBindingHash,
              createdAt,
              expiresAt: expiry,
            },
            select: {
              id: true,
            },
          });

          // Recheck authoritative time after persistence.
          // Reject expired or backward-clock results before commit.
          const observedAtMs = performance.now();
          const confirmedAt = await readDatabaseTime(tx);

          if (
            confirmedAt.getTime() < createdAt.getTime() ||
            confirmedAt.getTime() >= expiry.getTime()
          ) {
            throw unavailable();
          }

          const timing = createGoogleChallengeTiming(
            expiry.getTime(),
            confirmedAt.getTime(),
            observedAtMs,
          );

          return { expiry, timing };
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      const { expiry: expiresAt, timing } = persisted;

      if (
        !(expiresAt instanceof Date) ||
        !Number.isFinite(expiresAt.getTime())
      ) {
        throw unavailable();
      }

      // Include transaction completion and response latency.
      // Never return a challenge with an unusable lifetime.
      googleChallengeCookieMaxAge(timing);

      return Object.freeze({
        nonce: generated.nonce,
        browserBinding: generated.browserBinding,
        expiresAt: expiresAt.toISOString(),
        timing,
      });
    } catch {
      // Database and cryptographic errors may contain
      // internal details. Never expose or log them here.
      throw unavailable();
    }
  }

  /**
   * Issues a challenge and records its operation outcome atomically.
   * The caller must enforce origin, configuration and rate limits.
   * No cookie is issued by this service.
   */
  async issueCoordinated(
    proof: OperationFenceProof,
  ): Promise<CoordinatedIssuedGoogleChallenge> {
    if (!proof || proof.expectedKind !== 'GOOGLE_CHALLENGE') {
      throw new UnauthorizedException(
        'Google authentication could not be authorized.',
      );
    }

    try {
      const generated = this.secrets.generate();
      const cookieSlot = randomBytes(32).toString('hex');
      const credentials = new BrowserContextCredentialService();

      const persisted = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const fence = await beginLockedOperation(
            tx,
            credentials,
            proof,
            new Date(Date.now() + 10000),
          );

          if (fence.kind !== 'GOOGLE_CHALLENGE') {
            throw new UnauthorizedException();
          }

          await revalidateMutationBoundary(tx, fence);

          const createdAt = await readDatabaseTime(tx);

          const expiry = new Date(
            createdAt.getTime() +
              GOOGLE_CHALLENGE_SECRET_POLICY.ttlSeconds * 1000,
          );

          if (!Number.isFinite(expiry.getTime())) {
            throw unavailable();
          }

          await tx.authGoogleChallenge.create({
            data: {
              nonceHash: generated.nonceHash,
              browserBindingHash: generated.browserBindingHash,
              createdAt,
              expiresAt: expiry,
              operationId: fence.operationId,
              cookieSlot,
            },
            select: { id: true },
          });

          await revalidateMutationBoundary(tx, fence);

          const observedAtMs = performance.now();
          const confirmedAt = await readDatabaseTime(tx);

          if (
            confirmedAt.getTime() < createdAt.getTime() ||
            confirmedAt.getTime() >= expiry.getTime() ||
            confirmedAt.getTime() >=
              fence.processingDeadlineAt.getTime()
          ) {
            throw unavailable();
          }

          const outcome = await tx.authOperation.updateMany({
            where: {
              id: fence.operationId,
              contextId: fence.contextId,
              kind: 'GOOGLE_CHALLENGE',
              status: 'PROCESSING',
              expectedContextRevision: fence.revision,
              processingDeadlineAt: fence.processingDeadlineAt,
              expiresAt: { gt: confirmedAt },
              committedAt: null,
              accountCommittedAt: null,
              userId: null,
              sessionId: null,
              acknowledgedAt: null,
              resolvedAt: null,
            },
            data: {
              status: 'COMMITTED',
              committedAt: confirmedAt,
            },
          });

          if (outcome.count !== 1) {
            throw new ConflictException();
          }

          const timing = createGoogleChallengeTiming(
            expiry.getTime(),
            confirmedAt.getTime(),
            observedAtMs,
          );

          return {
            expiry,
            timing,
            operationId: fence.operationId,
          };
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      googleChallengeCookieMaxAge(persisted.timing);

      return Object.freeze({
        nonce: generated.nonce,
        browserBinding: generated.browserBinding,
        expiresAt: persisted.expiry.toISOString(),
        timing: persisted.timing,
        operationId: persisted.operationId,
        cookieSlot,
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new UnauthorizedException(
          'Google authentication could not be authorized.',
        );
      }

      if (error instanceof ConflictException) {
        throw new ConflictException(
          'Google authentication operation could not be completed.',
        );
      }

      throw unavailable();
    }
  }
}

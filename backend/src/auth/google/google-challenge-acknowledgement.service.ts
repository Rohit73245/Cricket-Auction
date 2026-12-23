import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
} from '../browser-context/browser-context-lifecycle.policy.js';

import {
  isRecoveryCredentialWithinLifetime,
} from '../operation/auth-operation-lifecycle.policy.js';

import {
  validateFenceProof,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid Google challenge acknowledgement.',
  );
}

function conflict(): ConflictException {
  return new ConflictException(
    'Google challenge acknowledgement unavailable.',
  );
}

@Injectable()
export class GoogleChallengeAcknowledgementService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GoogleChallengeSecretService,
  ) {}

  /**
   * Confirms receipt of a coordinated challenge.
   *
   * Does not consume the challenge or authorize login.
   * Does not issue credentials or advance context revision.
   */
  async acknowledge(
    proof: OperationFenceProof,
    challengeCookieSlot: unknown,
    browserBinding: unknown,
  ): Promise<Readonly<{ acknowledged: true }>> {
    validateFenceProof(proof, this.credentials);

    if (
      proof.expectedKind !== 'GOOGLE_CHALLENGE' ||
      !this.credentials.isValidCookieSlot(challengeCookieSlot) ||
      typeof browserBinding !== 'string' ||
      !this.credentials.isValidCredential(browserBinding)
    ) {
      throw unauthorized();
    }

    const bindingHash =
      this.secrets.hashBrowserBinding(browserBinding);

    try {
      await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          // Lock order: context -> operation -> challenge.
          const contextLocks = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthBrowserContext"
            WHERE "cookieSlot" =
              ${proof.context.cookieSlot}
            FOR UPDATE
          `;

          if (contextLocks.length !== 1) {
            throw unauthorized();
          }

          const context =
            await tx.authBrowserContext.findUniqueOrThrow({
              where: { id: contextLocks[0].id },
            });

          if (
            !this.credentials.matchesCredential(
              proof.context.credential,
              context.credentialHash,
            )
          ) {
            throw unauthorized();
          }

          const operationLocks = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthOperation"
            WHERE "contextId" = ${context.id}::uuid
              AND "recoveryCookieSlot" =
                ${proof.recoveryCookieSlot}
            FOR UPDATE
          `;

          if (operationLocks.length !== 1) {
            throw unauthorized();
          }

          const operation =
            await tx.authOperation.findUniqueOrThrow({
              where: { id: operationLocks[0].id },
            });

          if (
            operation.kind !== 'GOOGLE_CHALLENGE' ||
            !this.credentials.matchesCredential(
              proof.recoveryCredential,
              operation.recoveryTokenHash,
            )
          ) {
            throw unauthorized();
          }

          const challengeLocks = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthGoogleChallenge"
            WHERE "operationId" = ${operation.id}::uuid
              AND "cookieSlot" = ${challengeCookieSlot}
              AND "browserBindingHash" = ${bindingHash}
            FOR UPDATE
          `;

          if (challengeLocks.length !== 1) {
            throw unauthorized();
          }

          const challenge =
            await tx.authGoogleChallenge.findUniqueOrThrow({
              where: { id: challengeLocks[0].id },
            });

          const clocks = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT
              (clock_timestamp() AT TIME ZONE 'UTC') AS now
          `;

          const now = clocks[0]?.now;

          if (
            clocks.length !== 1 ||
            !(now instanceof Date) ||
            !Number.isFinite(now.getTime())
          ) {
            throw conflict();
          }

          if (
            !isContextActiveWithinLifetime(context, now) ||
            context.revision !== proof.context.expectedRevision ||
            operation.expectedContextRevision !== context.revision ||
            !isRecoveryCredentialWithinLifetime(
              operation.createdAt,
              operation.expiresAt,
              now,
            ) ||
            operation.credentialConfirmedAt === null ||
            operation.committedAt === null ||
            operation.processingDeadlineAt === null ||
            operation.credentialConfirmedAt.getTime() >
              operation.committedAt.getTime() ||
            operation.committedAt.getTime() >=
              operation.processingDeadlineAt.getTime() ||
            operation.committedAt.getTime() > now.getTime() ||
            operation.userId !== null ||
            operation.sessionId !== null ||
            operation.accountCommittedAt !== null ||
            operation.resolvedAt !== null ||
            challenge.consumedAt !== null ||
            challenge.createdAt.getTime() > now.getTime() ||
            challenge.expiresAt.getTime() <= now.getTime()
          ) {
            throw conflict();
          }

          // A duplicate acknowledgement may succeed only
          // while the same challenge remains eligible.
          if (operation.status === 'ACKNOWLEDGED') {
            if (
              operation.acknowledgedAt === null ||
              operation.acknowledgedAt.getTime() <
                operation.committedAt.getTime() ||
              operation.acknowledgedAt.getTime() >
                now.getTime()
            ) {
              throw conflict();
            }

            return;
          }

          if (
            operation.status !== 'COMMITTED' ||
            operation.acknowledgedAt !== null
          ) {
            throw conflict();
          }

          const updated = await tx.authOperation.updateMany({
            where: {
              id: operation.id,
              contextId: context.id,
              kind: 'GOOGLE_CHALLENGE',
              status: 'COMMITTED',
              expectedContextRevision: context.revision,
              acknowledgedAt: null,
              expiresAt: { gt: now },
            },
            data: {
              status: 'ACKNOWLEDGED',
              acknowledgedAt: now,
            },
          });

          if (updated.count !== 1) {
            throw conflict();
          }
        },
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );

      return Object.freeze({
        acknowledged: true as const,
      });

    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw conflict();
      }

      throw new ServiceUnavailableException(
        'Google challenge acknowledgement unavailable.',
      );
    }
  }
}

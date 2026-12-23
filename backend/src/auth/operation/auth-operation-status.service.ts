import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
} from '../browser-context/browser-context-lifecycle.policy.js';

import {
  validateFenceProof,
  type OperationFenceProof,
} from './auth-operation-fencing.policy.js';

import {
  configureSessionTransaction,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  classifyOperationStatus,
  isReconciliationKind,
  type ReconciledOperationStatus,
} from './auth-operation-status.policy.js';

import {
  finalizeLockedEmailLoginFailure,
} from './auth-operation-failure-mutation.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication operation status request.',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication operation status unavailable.',
  );
}

@Injectable()
export class AuthOperationStatusService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async status(
    proof: OperationFenceProof,
  ): Promise<Readonly<{
    outcome: ReconciledOperationStatus;
    contextRevision: bigint;
    originalRevision: bigint;
  }>> {
    const result = await this.executeStatus(proof, false);

    if (typeof result.originalRevision !== 'bigint') {
      throw new ServiceUnavailableException(
        'Authentication operation status unavailable.',
      );
    }

    return Object.freeze({
      outcome: result.outcome,
      contextRevision: result.contextRevision,
      originalRevision: result.originalRevision,
    });
  }

  async finalizeEmailLoginFailure(
    proof: OperationFenceProof,
  ): Promise<Readonly<{
    outcome: ReconciledOperationStatus;
    contextRevision: bigint;
  }>> {
    if (proof?.expectedKind !== 'EMAIL_LOGIN') {
      throw unauthorized();
    }

    return this.executeStatus(proof, true);
  }

  private async executeStatus(
    proof: OperationFenceProof,
    finalizeFailure: boolean,
  ): Promise<Readonly<{
    outcome: ReconciledOperationStatus;
    contextRevision: bigint;
    originalRevision?: bigint | null;
  }>> {
    validateFenceProof(proof, this.credentials);

    if (!isReconciliationKind(proof.expectedKind)) {
      throw unauthorized();
    }

    try {
      return await this.prisma.$transaction(
        async tx => {
          await configureSessionTransaction(tx);

          const contexts = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthBrowserContext"
            WHERE "cookieSlot" = ${proof.context.cookieSlot}
            FOR UPDATE
          `;

          if (contexts.length !== 1) {
            throw unauthorized();
          }

          const context =
            await tx.authBrowserContext.findUniqueOrThrow({
              where: { id: contexts[0].id },
            });

          if (
            context.cookieSlot !== proof.context.cookieSlot
            || !this.credentials.matchesCredential(
              proof.context.credential,
              context.credentialHash,
            )
          ) {
            throw unauthorized();
          }

          const operations = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthOperation"
            WHERE "contextId" = ${context.id}::uuid
              AND "recoveryCookieSlot" =
                ${proof.recoveryCookieSlot}
            FOR UPDATE
          `;

          if (operations.length !== 1) {
            throw unauthorized();
          }

          const operation =
            await tx.authOperation.findUniqueOrThrow({
              where: { id: operations[0].id },
            });

          if (
            operation.contextId !== context.id
            || operation.kind !== proof.expectedKind
            || operation.recoveryCookieSlot !==
              proof.recoveryCookieSlot
            || !this.credentials.matchesCredential(
              proof.recoveryCredential,
              operation.recoveryTokenHash,
            )
          ) {
            throw unauthorized();
          }

          const clocks = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          `;

          const now = clocks[0]?.now;

          if (
            clocks.length !== 1
            || !(now instanceof Date)
            || !Number.isFinite(now.getTime())
            || !isContextActiveWithinLifetime(context, now)
          ) {
            throw unavailable();
          }

          const evidence = {
            ...operation,
            currentContextRevision: context.revision,
            requestedContextRevision:
              proof.context.expectedRevision,
            now,
          };

          let outcome = classifyOperationStatus(evidence);

          let unlinked = 0;

          if (
            operation.status === 'FAILED'
            && operation.processingDeadlineAt !== null
          ) {
            throw unavailable();
          }

          if (
            outcome === 'FAILED'
            || (
              finalizeFailure
              && outcome === 'PENDING'
            )
          ) {
            unlinked =
              await tx.authOperation.count({
                where: {
                  id: operation.id,
                  contextId: context.id,
                  createdSession: { is: null },
                  rotatedRefreshHistory: { is: null },
                  googleChallenge: { is: null },
                  consumedGoogleChallenge: { is: null },
                  googleEnrollment: { is: null },
                  predecessorOperation: { is: null },
                },
              });

            if (unlinked !== 1) {
              throw unavailable();
            }
          }

          if (finalizeFailure) {
            if (
              operation.kind !== 'EMAIL_LOGIN'
              || context.revision !==
                proof.context.expectedRevision
              || context.revision !==
                operation.expectedContextRevision
            ) {
              throw unavailable();
            }

            if (outcome === 'PENDING') {
              // Capture immutable identity before mutation.
              const expectedOperationId = operation.id;
              const expectedContextId = context.id;

              await finalizeLockedEmailLoginFailure(tx, {
                ...evidence,
                operationId: expectedOperationId,
                contextId: expectedContextId,

                // Independently verified under the
                // context and operation locks.
                // The mutation also repeats the fence.
                hasLinkedMutation: unlinked !== 1,
              });

              const finalized =
                await tx.authOperation.findUniqueOrThrow({
                  where: { id: expectedOperationId },
                });

              const clocks = await tx.$queryRaw<
                Array<{ now: Date }>
              >`
                SELECT date_trunc(
                  'milliseconds',
                  clock_timestamp() AT TIME ZONE 'UTC'
                ) AS now
              `;

              const confirmedNow = clocks[0]?.now;

              if (
                clocks.length !== 1
                || !(confirmedNow instanceof Date)
                || !Number.isFinite(confirmedNow.getTime())
                || confirmedNow < now
                || !(finalized.resolvedAt instanceof Date)
                || finalized.resolvedAt < now
                || finalized.resolvedAt > confirmedNow
                || confirmedNow >= context.expiresAt
                || finalized.id !== expectedOperationId
                || finalized.contextId !== expectedContextId
                || finalized.kind !== 'EMAIL_LOGIN'
                || finalized.processingDeadlineAt !== null
              ) {
                throw unavailable();
              }

              outcome = classifyOperationStatus({
                ...finalized,
                currentContextRevision: context.revision,
                requestedContextRevision:
                  proof.context.expectedRevision,
                now: confirmedNow,
              });
            }

            if (outcome !== 'FAILED') {
              throw unavailable();
            }
          }

          if (outcome === 'UNAVAILABLE') {
            throw unavailable();
          }

          if (
            outcome === 'SESSION_COMMITTED'
            || outcome === 'REPLAY_REVOKED'
            || outcome === 'ACKNOWLEDGED'
            || outcome === 'RECOVERED'
          ) {
            if (!operation.userId || !operation.sessionId) {
              throw unavailable();
            }

            const users = await tx.$queryRaw<
              Array<{ id: string }>
            >`
              SELECT id FROM "User"
              WHERE id = ${operation.userId}::uuid
              FOR UPDATE
            `;

            if (
              users.length !== 1
              || users[0].id !== operation.userId
            ) {
              throw unavailable();
            }

            const sessions = await tx.$queryRaw<
              Array<{ id: string }>
            >`
              SELECT id FROM "AuthSession"
              WHERE id = ${operation.sessionId}::uuid
                AND "userId" = ${operation.userId}::uuid
                AND "browserContextId" = ${context.id}::uuid
              FOR UPDATE
            `;

            if (
              sessions.length !== 1
              || sessions[0].id !== operation.sessionId
            ) {
              throw unavailable();
            }

            const session =
              await tx.authSession.findUniqueOrThrow({
                where: { id: operation.sessionId },
              });

            if (
              session.id !== operation.sessionId
              || session.userId !== operation.userId
              || session.browserContextId !== context.id
              || !this.credentials.isValidCookieSlot(
                session.refreshCookieSlot,
              )
              || typeof session.refreshGeneration !== 'bigint'
              || session.refreshGeneration < 0n
              || !(session.createdAt instanceof Date)
              || !(session.expiresAt instanceof Date)
              || !Number.isFinite(session.createdAt.getTime())
              || !Number.isFinite(session.expiresAt.getTime())
              || session.expiresAt.getTime()
                - session.createdAt.getTime() !== 2592000000
              || !operation.committedAt
              || session.createdAt > operation.committedAt
              || session.createdAt > now
            ) {
              throw unavailable();
            }

            const refreshKind =
              operation.kind === 'SESSION_REFRESH'
              || operation.kind === 'SESSION_RESTORE';

            const replay =
              operation.refreshOutcome ===
                'REFRESH_REPLAY_REVOKED';

            const revoked =
              replay || outcome === 'RECOVERED';

            if (
              !refreshKind
              && (
                session.creationOperationId !== operation.id
                || session.refreshGeneration !== 0n
              )
            ) {
              throw unavailable();
            }

            if (revoked) {
              if (
                session.isContextAuthoritative
                || !(session.revokedAt instanceof Date)
                || !Number.isFinite(session.revokedAt.getTime())
                || session.revokedAt < session.createdAt
                || session.revokedAt > now
                || (
                  !replay
                  && (
                    !operation.resolvedAt
                    || session.revokedAt < operation.committedAt
                    || session.revokedAt > operation.resolvedAt
                  )
                )
                || (
                  replay
                  && session.revokedAt > operation.committedAt
                )
              ) {
                throw unavailable();
              }
            } else if (
              !session.isContextAuthoritative
              || session.revokedAt !== null
              || session.expiresAt <= now
            ) {
              throw unavailable();
            }
          }

          return Object.freeze({
            outcome,
            contextRevision: context.revision,
            ...(!finalizeFailure ? {
              originalRevision: operation.expectedContextRevision,
            } : {}),
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Authentication operation status unavailable.',
      );
    }
  }
}

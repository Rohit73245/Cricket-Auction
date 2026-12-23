import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { isContextActiveWithinLifetime } from '../browser-context/browser-context-lifecycle.policy.js';

import {
  validateFenceProof,
  type OperationFenceProof,
} from './auth-operation-fencing.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import { classifyLogoutStatus } from './auth-logout-status.policy.js';

import { classifyLogoutAcknowledgement } from './auth-logout-acknowledgement.policy.js';

import { matchesLogoutCompletionEvidence } from './auth-logout-evidence.policy.js';

import { isValidUserId } from '../account/account-id.policy.js';

function unauthorized() {
  return new UnauthorizedException(
    'Invalid authentication logout status request.',
  );
}

function unavailable() {
  return new ConflictException('Authentication logout status unavailable.');
}

@Injectable()
export class AuthLogoutStatusService {
  private readonly credentials = new BrowserContextCredentialService();

  constructor(private readonly prisma: PrismaService) {}

  // Internal recovery entry point.
  // No session issuance, revocation, rotation or cookie changes.
  async status(proof: OperationFenceProof): Promise<
    Readonly<{
      operationId: string;
      outcome: 'PENDING' | 'LOGOUT_COMMITTED';
      originalRevision: bigint;
      contextRevision: bigint;
    }>
  > {
    const result = await this.execute(proof, false);

    if (result.outcome === 'LOGOUT_ACKNOWLEDGED') {
      throw unavailable();
    }

    return Object.freeze({
      operationId: result.operationId,
      outcome: result.outcome,
      originalRevision: result.originalRevision,
      contextRevision: result.contextRevision,
    });
  }

  async acknowledge(proof: OperationFenceProof): Promise<
    Readonly<{
      operationId: string;
      outcome: 'LOGOUT_ACKNOWLEDGED';
      originalRevision: bigint;
      contextRevision: bigint;
      acknowledgedAt: Date;
    }>
  > {
    const result = await this.execute(proof, true);

    if (
      result.outcome !== 'LOGOUT_ACKNOWLEDGED' ||
      !(result.acknowledgedAt instanceof Date)
    ) {
      throw unavailable();
    }

    return Object.freeze({
      operationId: result.operationId,
      outcome: result.outcome,
      originalRevision: result.originalRevision,
      contextRevision: result.contextRevision,
      acknowledgedAt: new Date(result.acknowledgedAt.getTime()),
    });
  }

  private async execute(
    proof: OperationFenceProof,
    acknowledge: boolean,
  ): Promise<
    Readonly<{
      operationId: string;
      outcome: 'PENDING' | 'LOGOUT_COMMITTED' | 'LOGOUT_ACKNOWLEDGED';
      originalRevision: bigint;
      contextRevision: bigint;
      acknowledgedAt: Date | null;
    }>
  > {
    try {
      validateFenceProof(proof, this.credentials);

      if (proof.expectedKind !== 'SESSION_LOGOUT') {
        throw unauthorized();
      }

      const request = Object.freeze({
        ...proof,
        context: Object.freeze({ ...proof.context }),
      });

      return await this.prisma.$transaction(async (tx) => {
        await configureSessionTransaction(tx);

        const contexts = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "AuthBrowserContext"
          WHERE "cookieSlot" = ${request.context.cookieSlot}
          FOR UPDATE
        `;

        if (contexts.length !== 1) {
          throw unauthorized();
        }

        const context = await tx.authBrowserContext.findUniqueOrThrow({
          where: { id: contexts[0].id },
        });

        if (
          context.cookieSlot !== request.context.cookieSlot ||
          !this.credentials.matchesCredential(
            request.context.credential,
            context.credentialHash,
          )
        ) {
          throw unauthorized();
        }

        const operations = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "AuthOperation"
          WHERE "contextId" = ${context.id}::uuid
            AND "recoveryCookieSlot" =
              ${request.recoveryCookieSlot}
          FOR UPDATE
        `;

        if (operations.length !== 1) {
          throw unauthorized();
        }

        const operation = await tx.authOperation.findUniqueOrThrow({
          where: { id: operations[0].id },
        });

        if (
          operation.contextId !== context.id ||
          operation.kind !== 'SESSION_LOGOUT' ||
          operation.recoveryCookieSlot !== request.recoveryCookieSlot ||
          !this.credentials.matchesCredential(
            request.recoveryCredential,
            operation.recoveryTokenHash,
          )
        ) {
          throw unauthorized();
        }

        const unlinked = await tx.authOperation.count({
          where: {
            id: operation.id,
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

        const readClock = async (): Promise<Date> => {
          const rows = await tx.$queryRaw<Array<{ now: Date }>>`
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          `;

          const now = rows[0]?.now;

          if (
            rows.length !== 1 ||
            !(now instanceof Date) ||
            !Number.isFinite(now.getTime())
          ) {
            throw new Error('Database clock unavailable');
          }

          return now;
        };

        const originalRevision = operation.expectedContextRevision;

        if (typeof originalRevision !== 'bigint') {
          throw unavailable();
        }

        const classify = (now: Date) => {
          if (!isContextActiveWithinLifetime(context, now)) {
            throw unavailable();
          }

          const evidence = {
            ...operation,
            expectedContextRevision: originalRevision,
            currentContextRevision: context.revision,
            requestedContextRevision: request.context
              .expectedRevision as bigint,
            now,
          };

          if (acknowledge) {
            return classifyLogoutAcknowledgement(evidence) === 'UNAVAILABLE'
              ? 'UNAVAILABLE'
              : 'LOGOUT_COMMITTED';
          }

          return classifyLogoutStatus(evidence);
        };

        let now = await readClock();
        const outcome = classify(now);

        if (outcome === 'UNAVAILABLE') {
          throw unavailable();
        }

        if (outcome === 'LOGOUT_COMMITTED') {
          const userId = operation.userId;
          const sessionId = operation.sessionId;

          if (
            !userId ||
            !sessionId ||
            !isValidUserId(userId) ||
            !isValidUserId(sessionId) ||
            !(await lockSessionUser(tx, userId)) ||
            !(await lockAuthSession(tx, userId, sessionId))
          ) {
            throw unavailable();
          }

          const session = await tx.authSession.findUniqueOrThrow({
            where: { id: sessionId },
          });

          const authoritative = await tx.authSession.count({
            where: {
              browserContextId: context.id,
              isContextAuthoritative: true,
            },
          });

          const finalNow = await readClock();

          if (
            finalNow < now ||
            classify(finalNow) !== outcome ||
            authoritative !== 0 ||
            session.id !== sessionId ||
            session.browserContextId !== context.id ||
            session.userId !== userId ||
            !(session.revokedAt instanceof Date) ||
            !(session.createdAt instanceof Date) ||
            !Number.isFinite(session.createdAt.getTime()) ||
            session.revokedAt < session.createdAt ||
            !operation.committedAt ||
            session.createdAt > operation.committedAt ||
            !matchesLogoutCompletionEvidence(
              {
                operationId: operation.id,
                contextId: context.id,
                userId,
                sessionId,
                originalRevision,
              },
              {
                operationId: operation.id,
                contextId: context.id,
                userId,
                sessionId,
                originalRevision,
                kind: operation.kind,
                status: outcome,
                currentRevision: context.revision,
                sessionContextId: session.browserContextId,
                sessionUserId: session.userId,
                sessionIsAuthoritative: session.isContextAuthoritative,
                revokedAt: session.revokedAt,
                committedAt: operation.committedAt,
              },
              finalNow,
            )
          ) {
            throw unavailable();
          }

          now = finalNow;
        }

        if (classify(now) !== outcome) {
          throw unavailable();
        }

        if (acknowledge) {
          if (outcome !== 'LOGOUT_COMMITTED') {
            throw unavailable();
          }

          let acknowledgedAt = operation.acknowledgedAt;

          if (operation.status === 'COMMITTED') {
            const rows = await tx.$queryRaw<Array<{ acknowledgedAt: Date }>>`
              WITH timing AS MATERIALIZED (
                SELECT date_trunc(
                  'milliseconds',
                  clock_timestamp() AT TIME ZONE 'UTC'
                ) AS now
              )
              UPDATE "AuthOperation" o
              SET
                status = 'ACKNOWLEDGED',
                "acknowledgedAt" = t.now,
                "updatedAt" = t.now
              FROM "AuthBrowserContext" c,
                   "AuthSession" s,
                   timing t
              WHERE o.id = ${operation.id}::uuid
                AND o."contextId" = ${context.id}::uuid
                AND o.kind = 'SESSION_LOGOUT'
                AND o.status = 'COMMITTED'
                AND o."expectedContextRevision" =
                  ${originalRevision}
                AND o."userId" = ${operation.userId}::uuid
                AND o."sessionId" = ${operation.sessionId}::uuid
                AND o."committedAt" = ${operation.committedAt}
                AND o."acknowledgedAt" IS NULL
                AND o."resolvedAt" IS NULL
                AND o."accountCommittedAt" IS NULL
                AND o."successorOperationId" IS NULL
                AND o."refreshOutcome" IS NULL
                AND o."expiresAt" > t.now
                AND o."committedAt" <= t.now
                AND t.now >= ${now}
                AND c.id = o."contextId"
                AND c.status = 'ACTIVE'
                AND c.revision = ${context.revision}
                AND c."expiresAt" > t.now
                AND s.id = o."sessionId"
                AND s."userId" = o."userId"
                AND s."browserContextId" = c.id
                AND s."isContextAuthoritative" = FALSE
                AND s."revokedAt" IS NOT NULL
                AND s."revokedAt" <= o."committedAt"
                AND NOT EXISTS (
                  SELECT 1 FROM "AuthSession" a
                  WHERE a."browserContextId" = c.id
                    AND a."isContextAuthoritative" = TRUE
                )
              RETURNING o."acknowledgedAt"
            `;

            if (rows.length !== 1) {
              throw unavailable();
            }

            acknowledgedAt = rows[0].acknowledgedAt;

            const verifiedAt = await readClock();

            if (
              !(acknowledgedAt instanceof Date) ||
              !Number.isFinite(acknowledgedAt.getTime()) ||
              acknowledgedAt < now ||
              verifiedAt < acknowledgedAt ||
              !isContextActiveWithinLifetime(context, verifiedAt) ||
              classifyLogoutAcknowledgement({
                ...operation,
                status: 'ACKNOWLEDGED',
                acknowledgedAt,
                expectedContextRevision: originalRevision,
                currentContextRevision: context.revision,
                requestedContextRevision: request.context
                  .expectedRevision as bigint,
                now: verifiedAt,
              }) !== 'ALREADY_ACKNOWLEDGED'
            ) {
              throw unavailable();
            }
          } else if (operation.status !== 'ACKNOWLEDGED') {
            throw unavailable();
          }

          if (
            !(acknowledgedAt instanceof Date) ||
            !Number.isFinite(acknowledgedAt.getTime())
          ) {
            throw unavailable();
          }

          return Object.freeze({
            operationId: operation.id,
            outcome: 'LOGOUT_ACKNOWLEDGED' as const,
            originalRevision,
            contextRevision: context.revision,
            acknowledgedAt,
          });
        }

        return Object.freeze({
          operationId: operation.id,
          outcome,
          originalRevision,
          contextRevision: context.revision,
          acknowledgedAt: null,
        });
      }, SESSION_TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Authentication logout status unavailable.',
      );
    }
  }
}

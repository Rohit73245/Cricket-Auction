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
  validateFenceProof,
  type OperationFenceProof,
} from './auth-operation-fencing.policy.js';

import {
  classifyLostResponseRecovery,
} from './auth-lost-response-recovery.policy.js';

import {
  recoverLockedSessionOutcome,
  type LockedLostResponseRecoveryEvidence,
} from './auth-lost-response-recovery-mutation.policy.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

import {
  isRefreshCookieSlot,
} from '../session/coordinated-refresh-binding.policy.js';

import {
  readAuthoritativeRefreshCookie,
  type AuthoritativeRefreshCookieReader,
} from './auth-authoritative-cookie-reader.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication recovery.',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication recovery unavailable.',
  );
}

@Injectable()
export class AuthLostResponseRecoveryService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
  ) {}

  /**
   * Internal lost-response recovery service.
   *
   * HTTP callers must verify request origin and
   * authoritative cookie ownership, and establish
   * that the committed credentials are unavailable.
   *
   * Never issues replacement credentials.
   */
  async recover(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
  ): Promise<Readonly<{
    outcome: 'RECOVERED' | 'CONTINUE_ENROLLMENT'
      | 'ACKNOWLEDGEMENT_REQUIRED';
    contextRevision: bigint;
  }>> {
    return this.executeRecover(
      proof, refreshToken, refreshCookieSlot,
    );
  }

  async recoverWithAuthoritativeCookie(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
  ): Promise<Readonly<{
    outcome: 'RECOVERED' | 'CONTINUE_ENROLLMENT'
      | 'ACKNOWLEDGEMENT_REQUIRED';
    contextRevision: bigint;
  }>> {
    if (typeof reader !== 'function') {
      throw unauthorized();
    }

    return this.executeRecover(
      proof, null, null, reader,
    );
  }

  private async executeRecover(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
    reader?: AuthoritativeRefreshCookieReader,
  ): Promise<Readonly<{
    outcome: 'RECOVERED' | 'CONTINUE_ENROLLMENT'
      | 'ACKNOWLEDGEMENT_REQUIRED';
    contextRevision: bigint;
  }>> {
    validateFenceProof(proof, this.credentials);

    if (
      proof.expectedKind !== 'EMAIL_LOGIN' &&
      proof.expectedKind !== 'GOOGLE_LOGIN' &&
      proof.expectedKind !== 'GOOGLE_ENROLLMENT' &&
      proof.expectedKind !== 'SESSION_REFRESH' &&
      proof.expectedKind !== 'SESSION_RESTORE'
    ) {
      throw unauthorized();
    }

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await configureSessionTransaction(tx);

          // Global lock order:
          // context -> operation -> user -> session.

          const contexts = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthBrowserContext"
            WHERE "cookieSlot" =
              ${proof.context.cookieSlot}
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
            context.cookieSlot !== proof.context.cookieSlot ||
            !this.credentials.matchesCredential(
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
            operation.contextId !== context.id ||
            operation.kind !== proof.expectedKind ||
            operation.recoveryCookieSlot !==
              proof.recoveryCookieSlot ||
            !this.credentials.matchesCredential(
              proof.recoveryCredential,
              operation.recoveryTokenHash,
            )
          ) {
            throw unauthorized();
          }

          if (
            context.revision !==
              proof.context.expectedRevision ||
            operation.userId === null ||
            operation.successorOperationId !== null
          ) {
            throw unavailable();
          }

          const userId = operation.userId;
          const sessionId = operation.sessionId;

          if (!(await lockSessionUser(tx, userId))) {
            throw unavailable();
          }

          if (
            sessionId !== null &&
            !(await lockAuthSession(
              tx, userId, sessionId,
            ))
          ) {
            throw unavailable();
          }

          const session = sessionId === null
            ? null
            : await tx.authSession.findUniqueOrThrow({
                where: { id: sessionId },
              });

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
            clocks.length !== 1 ||
            !(now instanceof Date) ||
            !Number.isFinite(now.getTime()) ||
            !isContextActiveWithinLifetime(context, now)
          ) {
            throw unavailable();
          }

          const evidence:
            Omit<LockedLostResponseRecoveryEvidence, 'sessionId'> & {
              sessionId: string | null;
            } = {
              operationId: operation.id,
              contextId: context.id,
              userId,
              sessionId,
              kind: operation.kind,
              status: operation.status,
              refreshOutcome: operation.refreshOutcome,
              expectedContextRevision:
                operation.expectedContextRevision,
              currentContextRevision: context.revision,
              createdAt: operation.createdAt,
              expiresAt: operation.expiresAt,
              credentialConfirmedAt:
                operation.credentialConfirmedAt,
              committedAt: operation.committedAt,
              acknowledgedAt: operation.acknowledgedAt,
              accountCommittedAt:
                operation.accountCommittedAt,
              resolvedAt: operation.resolvedAt,
              successorOperationId:
                operation.successorOperationId,
              now,
            };

          const outcome =
            classifyLostResponseRecovery(evidence);

          if (outcome === 'UNAVAILABLE') {
            throw unavailable();
          }

          if (outcome === 'CONTINUE_ENROLLMENT') {
            if (
              session !== null ||
              refreshToken !== null ||
              refreshCookieSlot !== null
            ) {
              throw unavailable();
            }

            return Object.freeze({
              outcome: 'CONTINUE_ENROLLMENT' as const,
              contextRevision: context.revision,
            });
          }

          if (
            session === null ||
            sessionId === null ||
            session.id !== sessionId ||
            session.userId !== userId ||
            session.browserContextId !== context.id
          ) {
            throw unavailable();
          }

          if (reader !== undefined) {
            const supplied =
              readAuthoritativeRefreshCookie(
                reader,
                session.refreshCookieSlot,
              );

            refreshToken = supplied.refreshToken;
            refreshCookieSlot = supplied.refreshCookieSlot;
          }

          // A supplied credential must never be
          // silently treated as a missing credential.
          if (
            refreshToken !== null ||
            refreshCookieSlot !== null
          ) {
            if (
              outcome !== 'REVOKE_SESSION' ||
              typeof refreshToken !== 'string' ||
              !isRefreshCookieSlot(refreshCookieSlot) ||
              session.refreshCookieSlot !==
                refreshCookieSlot ||
              !session.isContextAuthoritative ||
              session.revokedAt !== null ||
              session.expiresAt <= now
            ) {
              throw unauthorized();
            }

            let hash: unknown;

            try {
              hash =
                this.refreshTokens.hashPresentedToken(
                  refreshToken,
                );
            } catch {
              throw unauthorized();
            }

            if (
              hash !== session.refreshTokenHash ||
              !this.credentials.matchesCredential(
                refreshToken,
                session.refreshTokenHash,
              )
            ) {
              throw unauthorized();
            }

            return Object.freeze({
              outcome:
                'ACKNOWLEDGEMENT_REQUIRED' as const,
              contextRevision: context.revision,
            });
          }

          if (outcome === 'ALREADY_RECOVERED') {
            if (
              session.isContextAuthoritative ||
              session.revokedAt === null ||
              operation.resolvedAt === null ||
              session.revokedAt > operation.resolvedAt
            ) {
              throw unavailable();
            }

            return Object.freeze({
              outcome: 'RECOVERED' as const,
              contextRevision: context.revision,
            });
          }

          if (outcome === 'REVOKE_SESSION') {
            if (
              !session.isContextAuthoritative ||
              session.revokedAt !== null ||
              session.expiresAt <= now
            ) {
              throw unavailable();
            }
          } else if (
            session.isContextAuthoritative ||
            session.revokedAt === null
          ) {
            throw unavailable();
          }

          const contextRevision =
            await recoverLockedSessionOutcome(
              tx,
              { ...evidence, sessionId },
            );

          return Object.freeze({
            outcome: 'RECOVERED' as const,
            contextRevision,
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
        'Authentication recovery unavailable.',
      );
    }
  }
}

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
  classifySessionAcknowledgement,
} from './auth-session-acknowledgement.policy.js';

import {
  acknowledgeLockedSessionOutcome,
  type LockedSessionAcknowledgementEvidence,
} from './auth-session-acknowledgement-mutation.policy.js';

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

import {
  validateRestorationPredecessor,
  type RestorationPredecessor,
} from '../session/coordinated-restoration-predecessor.policy.js';

import {
  verifyLockedRestorationSuccessor,
} from '../session/coordinated-restoration-successor.policy.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid session acknowledgement.',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Session acknowledgement unavailable.',
  );
}

export interface ReconciledSessionMetadata {
  readonly operationId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly contextRevision: bigint;
  readonly contextExpiresAt: Date;
  readonly sessionCreatedAt: Date;
  readonly sessionExpiresAt: Date;
  readonly refreshCookieSlot: string;
  readonly refreshGeneration: bigint;
}

type SessionAcknowledgementResult = Readonly<{
  acknowledged: true;
  outcome: 'SESSION' | 'REVOKED';
}>;

@Injectable()
export class AuthSessionAcknowledgementService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
  ) {}

  /**
   * Internal acknowledgement service.
   *
   * Does not issue credentials, create sessions,
   * rotate tokens or extend session lifetime.
   *
   * HTTP integration must independently enforce
   * cookie ownership and request-origin policies.
   */
  async acknowledge(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
  ): Promise<Readonly<{
    acknowledged: true;
    outcome: 'SESSION' | 'REVOKED';
  }>> {
    return this.executeAcknowledge(
      proof, refreshToken, refreshCookieSlot,
    );
  }

  async acknowledgeWithAuthoritativeCookie(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
  ): Promise<Readonly<{
    acknowledged: true;
    outcome: 'SESSION' | 'REVOKED';
  }>> {
    if (typeof reader !== 'function') {
      throw unauthorized();
    }

    return this.executeAcknowledge(
      proof, null, null, reader,
    );
  }

  /**
   * Read-only reconciliation of an already acknowledged session.
   * Never creates, rotates, revokes or extends credentials.
   */
  async reconcileWithAuthoritativeCookie(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
  ): Promise<Readonly<ReconciledSessionMetadata>> {
    if (typeof reader !== 'function') {
      throw unauthorized();
    }

    const result = await this.executeAcknowledge(
      proof, null, null, reader, true,
    );

    if (!('refreshGeneration' in result)) {
      throw unavailable();
    }

    return result;
  }

  /**
   * Reconcile only the exact acknowledged restoration successor.
   * Does not issue or rotate credentials.
   */
  async reconcileRestorationSuccessor(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
    predecessor: RestorationPredecessor,
    originalRevision: bigint,
  ): Promise<Readonly<ReconciledSessionMetadata>> {
    if (
      proof.expectedKind !== 'SESSION_RESTORE' ||
      typeof reader !== 'function' ||
      typeof originalRevision !== 'bigint' ||
      originalRevision < 1n ||
      proof.context.expectedRevision !== originalRevision + 2n
    ) {
      throw unauthorized();
    }

    const identity = validateRestorationPredecessor(
      predecessor,
    );

    return this.executeAcknowledge(
      proof, null, null, reader, true,
      Object.freeze({
        predecessor: identity,
        originalRevision,
      }),
    );
  }

  async acknowledgeRestorationSuccessor(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
    predecessor: RestorationPredecessor,
    originalRevision: bigint,
  ): Promise<SessionAcknowledgementResult> {
    if (
      proof.expectedKind !== 'SESSION_RESTORE' ||
      typeof reader !== 'function' ||
      typeof originalRevision !== 'bigint' ||
      originalRevision < 1n ||
      proof.context.expectedRevision !== originalRevision + 2n
    ) {
      throw unauthorized();
    }

    const identity = validateRestorationPredecessor(
      predecessor,
    );

    return this.executeAcknowledge(
      proof, null, null, reader, false,
      Object.freeze({
        predecessor: identity,
        originalRevision,
      }),
    );
  }

  private async executeAcknowledge(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
    reader?: AuthoritativeRefreshCookieReader,
    reconcileOnly?: false,
    successor?: Readonly<{
      predecessor: RestorationPredecessor;
      originalRevision: bigint;
    }>,
  ): Promise<SessionAcknowledgementResult>;

  private async executeAcknowledge(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
    reader: AuthoritativeRefreshCookieReader,
    reconcileOnly: true,
    successor?: Readonly<{
      predecessor: RestorationPredecessor;
      originalRevision: bigint;
    }>,
  ): Promise<Readonly<ReconciledSessionMetadata>>;

  private async executeAcknowledge(
    proof: OperationFenceProof,
    refreshToken: unknown,
    refreshCookieSlot: unknown,
    reader?: AuthoritativeRefreshCookieReader,
    reconcileOnly = false,
    successor?: Readonly<{
      predecessor: RestorationPredecessor;
      originalRevision: bigint;
    }>,
  ): Promise<
    SessionAcknowledgementResult |
    Readonly<ReconciledSessionMetadata>
  > {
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
            operation.sessionId === null ||
            operation.resolvedAt !== null ||
            operation.successorOperationId !== null
          ) {
            throw unavailable();
          }

          const userId = operation.userId;
          const sessionId = operation.sessionId;

          if (successor !== undefined) {
            if (
              operation.kind !== 'SESSION_RESTORE' ||
              (
                operation.status !== 'ACKNOWLEDGED' &&
                (
                  reconcileOnly ||
                  operation.status !== 'COMMITTED'
                )
              ) ||
              operation.id === successor.predecessor.operationId ||
              userId !== successor.predecessor.userId ||
              sessionId !== successor.predecessor.sessionId ||
              context.revision !== successor.originalRevision + 2n
            ) {
              throw unauthorized();
            }

            const predecessors = await tx.$queryRaw<
              Array<{ id: string }>
            >`
              SELECT id
              FROM "AuthOperation"
              WHERE id = ${successor.predecessor.operationId}::uuid
                AND "contextId" = ${context.id}::uuid
              FOR UPDATE
            `;

            if (
              predecessors.length !== 1 ||
              predecessors[0]?.id !==
                successor.predecessor.operationId
            ) {
              throw unauthorized();
            }
          }

          if (
            !(await lockSessionUser(tx, userId)) ||
            !(await lockAuthSession(
              tx, userId, sessionId,
            ))
          ) {
            throw unavailable();
          }

          const session =
            await tx.authSession.findUniqueOrThrow({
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
            LockedSessionAcknowledgementEvidence = {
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
              now,
            };

          const outcome =
            classifySessionAcknowledgement(evidence);

          if (
            outcome === 'UNAVAILABLE' ||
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

          if (outcome === 'SESSION') {
            if (
              !isRefreshCookieSlot(refreshCookieSlot) ||
              session.refreshCookieSlot !==
                refreshCookieSlot ||
              typeof refreshToken !== 'string' ||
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
              typeof hash !== 'string' ||
              !this.credentials.matchesCredential(
                refreshToken,
                session.refreshTokenHash,
              ) ||
              hash !== session.refreshTokenHash
            ) {
              throw unauthorized();
            }
          } else {
            // Revoked outcomes acknowledge only the
            // durable revocation result, never a session.
            if (
              session.isContextAuthoritative ||
              session.revokedAt === null ||
              refreshToken !== null ||
              refreshCookieSlot !== null
            ) {
              throw unavailable();
            }
          }

          if (successor !== undefined) {
            await verifyLockedRestorationSuccessor(
              tx,
              Object.freeze({
                contextId: context.id,
                successorOperationId: operation.id,
                originalRevision: successor.originalRevision,
                currentRevision: context.revision,
                predecessor: successor.predecessor,
              }),
            );
          }

          if (reconcileOnly) {
            if (
              outcome !== 'SESSION' ||
              operation.status !== 'ACKNOWLEDGED' ||
              operation.acknowledgedAt === null ||
              operation.committedAt === null ||
              operation.refreshOutcome === 'REFRESH_REPLAY_REVOKED' ||
              typeof operation.expectedContextRevision !== 'bigint' ||
              context.revision !==
                operation.expectedContextRevision + 1n ||
              !isRefreshCookieSlot(session.refreshCookieSlot) ||
              typeof session.refreshGeneration !== 'bigint' ||
              session.refreshGeneration < 0n ||
              !(session.createdAt instanceof Date) ||
              !(session.expiresAt instanceof Date) ||
              !(context.expiresAt instanceof Date) ||
              !Number.isFinite(session.createdAt.getTime()) ||
              !Number.isFinite(session.expiresAt.getTime()) ||
              !Number.isFinite(context.expiresAt.getTime()) ||
              session.expiresAt.getTime() -
                session.createdAt.getTime() !== 2592000000 ||
              session.createdAt > operation.committedAt ||
              session.createdAt > now ||
              session.expiresAt <= now ||
              context.expiresAt.getTime() !==
                session.expiresAt.getTime()
            ) {
              throw unavailable();
            }

            const rotation =
              operation.kind === 'SESSION_REFRESH' ||
              operation.kind === 'SESSION_RESTORE';

            if (
              rotation
                ? (
                    operation.refreshOutcome !== 'REFRESH_ROTATED' ||
                    session.refreshGeneration < 1n
                  )
                : (
                    session.creationOperationId !== operation.id ||
                    session.refreshGeneration !== 0n
                  )
            ) {
              throw unavailable();
            }

            if (rotation) {
              const history = await tx.$queryRaw<Array<{
                sessionId: string;
                tokenHash: string;
                refreshCookieSlot: string | null;
                refreshGeneration: bigint | null;
                rotationOperationId: string | null;
                consumedAt: Date;
              }>>`
                SELECT
                  "sessionId",
                  "tokenHash",
                  "refreshCookieSlot",
                  "refreshGeneration",
                  "rotationOperationId",
                  "consumedAt"
                FROM "AuthRefreshTokenHistory"
                WHERE "rotationOperationId" = ${operation.id}::uuid
                FOR SHARE
              `;

              const previous = history[0];

              if (
                history.length !== 1 ||
                !previous ||
                previous.sessionId !== session.id ||
                previous.rotationOperationId !== operation.id ||
                !isRefreshCookieSlot(previous.refreshCookieSlot) ||
                previous.refreshCookieSlot === session.refreshCookieSlot ||
                typeof previous.tokenHash !== 'string' ||
                !/^[0-9a-f]{64}$/.test(previous.tokenHash) ||
                previous.tokenHash === session.refreshTokenHash ||
                typeof previous.refreshGeneration !== 'bigint' ||
                previous.refreshGeneration < 0n ||
                previous.refreshGeneration + 1n !== session.refreshGeneration ||
                !(previous.consumedAt instanceof Date) ||
                !Number.isFinite(previous.consumedAt.getTime()) ||
                previous.consumedAt < operation.createdAt ||
                previous.consumedAt < session.createdAt ||
                previous.consumedAt > operation.committedAt ||
                previous.consumedAt.getTime() !== session.lastUsedAt.getTime()
              ) {
                throw unavailable();
              }
            }

            return Object.freeze({
              operationId: operation.id,
              userId: session.userId,
              sessionId: session.id,
              contextRevision: context.revision,
              contextExpiresAt: context.expiresAt,
              sessionCreatedAt: session.createdAt,
              sessionExpiresAt: session.expiresAt,
              refreshCookieSlot: session.refreshCookieSlot,
              refreshGeneration: session.refreshGeneration,
            });
          }

          await acknowledgeLockedSessionOutcome(
            tx,
            evidence,
          );

          return Object.freeze({
            acknowledged: true as const,
            outcome,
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
        'Session acknowledgement unavailable.',
      );
    }
  }
}

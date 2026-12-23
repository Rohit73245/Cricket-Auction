import {
  Injectable,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  AuthSessionAcknowledgementService,
} from '../operation/auth-session-acknowledgement.service.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  AuthoritativeRefreshCookieReader,
} from '../operation/auth-authoritative-cookie-reader.policy.js';

import {
  validateRestorationPredecessor,
  type RestorationPredecessor,
} from '../session/coordinated-restoration-predecessor.policy.js';

type RecoveryMetadata = Awaited<
  ReturnType<
    AuthSessionAcknowledgementService['reconcileRestorationSuccessor']
  >
>;

function snapshotMetadata(metadata: RecoveryMetadata) {
  return Object.freeze({
    operationId: metadata.operationId,
    userId: metadata.userId,
    sessionId: metadata.sessionId,
    contextRevision: metadata.contextRevision,
    contextExpiresAt: metadata.contextExpiresAt.getTime(),
    sessionCreatedAt: metadata.sessionCreatedAt.getTime(),
    sessionExpiresAt: metadata.sessionExpiresAt.getTime(),
    refreshCookieSlot: metadata.refreshCookieSlot,
    refreshGeneration: metadata.refreshGeneration,
  });
}

function sameMetadata(
  first: ReturnType<typeof snapshotMetadata>,
  second: ReturnType<typeof snapshotMetadata>,
): boolean {
  return (
    first.operationId === second.operationId &&
    first.userId === second.userId &&
    first.sessionId === second.sessionId &&
    first.contextRevision === second.contextRevision &&
    first.contextExpiresAt === second.contextExpiresAt &&
    first.sessionCreatedAt === second.sessionCreatedAt &&
    first.sessionExpiresAt === second.sessionExpiresAt &&
    first.refreshCookieSlot === second.refreshCookieSlot &&
    first.refreshGeneration === second.refreshGeneration
  );
}

@Injectable()
export class CoordinatedRestorationRecoveryWorkflowService {
  constructor(
    private readonly acknowledgement:
      AuthSessionAcknowledgementService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async recover(
    proof: OperationFenceProof,
    reader: AuthoritativeRefreshCookieReader,
    predecessor: RestorationPredecessor,
    originalRevision: bigint,
  ) {
    if (
      proof?.expectedKind !== 'SESSION_RESTORE' ||
      typeof reader !== 'function' ||
      typeof originalRevision !== 'bigint' ||
      originalRevision < 1n ||
      proof.context.expectedRevision !== originalRevision + 2n
    ) {
      throw new UnauthorizedException(
        'Invalid restoration recovery.',
      );
    }

    const identity = validateRestorationPredecessor(
      predecessor,
    );

    const stableProof: OperationFenceProof = Object.freeze({
      context: Object.freeze({
        cookieSlot: proof.context.cookieSlot,
        credential: proof.context.credential,
        expectedRevision: proof.context.expectedRevision,
      }),
      recoveryCookieSlot: proof.recoveryCookieSlot,
      recoveryCredential: proof.recoveryCredential,
      expectedKind: proof.expectedKind,
    });

    const acknowledgement =
      await this.acknowledgement.acknowledgeRestorationSuccessor(
        stableProof,
        reader,
        identity,
        originalRevision,
      );

    if (
      acknowledgement.acknowledged !== true ||
      acknowledgement.outcome !== 'SESSION'
    ) {
      throw new UnauthorizedException(
        'Invalid restoration recovery.',
      );
    }

    const metadata =
      await this.acknowledgement.reconcileRestorationSuccessor(
        stableProof,
        reader,
        identity,
        originalRevision,
      );

    const snapshot = snapshotMetadata(metadata);

    const sessionExpiresAt = snapshot.sessionExpiresAt;
    const contextExpiresAt = snapshot.contextExpiresAt;

    const now = Date.now();

    if (
      snapshot.userId !== identity.userId ||
      snapshot.sessionId !== identity.sessionId ||
      snapshot.operationId === identity.operationId ||
      snapshot.contextRevision !== originalRevision + 2n ||
      snapshot.refreshGeneration !== 1n ||
      !Number.isFinite(snapshot.sessionCreatedAt) ||
      !Number.isFinite(sessionExpiresAt) ||
      !Number.isFinite(contextExpiresAt) ||
      sessionExpiresAt <= now ||
      contextExpiresAt <= now
    ) {
      throw new UnauthorizedException(
        'Invalid restoration recovery.',
      );
    }

    try {
      const issued = await this.accessTokens.issue({
        userId: snapshot.userId,
        sessionId: snapshot.sessionId,
      });

      // Revalidate durable authority after asynchronous signing.
      // Reconciliation is read-only and does not rotate credentials.
      const confirmed = snapshotMetadata(
        await this.acknowledgement.reconcileRestorationSuccessor(
          stableProof,
          reader,
          identity,
          originalRevision,
        ),
      );

      if (
        !sameMetadata(snapshot, confirmed) ||
        Date.now() >= sessionExpiresAt ||
        Date.now() >= contextExpiresAt
      ) {
        throw new Error('Recovery lifetime expired.');
      }

      return Object.freeze({
        operationId: snapshot.operationId,
        userId: snapshot.userId,
        sessionId: snapshot.sessionId,
        accessToken: issued.accessToken,
        tokenType: issued.tokenType,
        expiresIn: issued.expiresIn,
        contextRevision: snapshot.contextRevision,
        contextExpiresAt:
          new Date(snapshot.contextExpiresAt).toISOString(),
        sessionCreatedAt:
          new Date(snapshot.sessionCreatedAt).toISOString(),
        sessionExpiresAt:
          new Date(snapshot.sessionExpiresAt).toISOString(),
        refreshCookieSlot: snapshot.refreshCookieSlot,
        refreshGeneration: snapshot.refreshGeneration,
      });
    } catch {
      throw new ServiceUnavailableException(
        'Restoration recovery temporarily unavailable.',
      );
    }
  }
}

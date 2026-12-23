import {
  selectRestorationSuccessorCandidate,
} from './restoration-successor-recovery.policy';

import { firstValueFrom } from 'rxjs';

import {
  BrowserEmailCompletionReceiptStore,
} from './browser-email-completion-receipt';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import {
  BrowserAuthLock,
  type BrowserAuthLockResult,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptReconciledSessionMetadata,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

export type SessionMetadataReconciliationResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'SESSION_METADATA_RECONCILED';
      operationId: string;
      contextRevision: string;
    }>;

export class BrowserSessionReconciliation {
  readonly #restorationIdentities = new WeakMap<
    object,
    Readonly<{
      operationId: string;
      originalRevision: string;
      userId: string;
      sessionId: string;
    }>
  >();

  /**
   * Memory-only restoration evidence for the exact
   * acknowledged email-login completion receipt.
   *
   * Reading evidence does not authorize restoration.
   * Execution must independently verify ownership,
   * metadata, browser locking and server identity.
   */
  /**
   * Read-only confirmation of finalized restoration metadata.
   * Does not authorize adoption or consume recovery evidence.
   */
  confirmsRestoredMetadata(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    try {
      const current = this.storage.read();
      const now = this.now();

      return (
        current.kind === 'AVAILABLE' &&
        expected.operation === null &&
        expected.preparation === null &&
        expected.refresh !== null &&
        expected.refresh.generation === '1' &&
        Number.isFinite(now) &&
        now < Date.parse(expected.context.expiresAt) &&
        now < Date.parse(expected.refresh.expiresAt) &&
        sameBrowserMetadata(current.metadata, expected)
      );
    } catch {
      return false;
    }
  }

  /**
   * Select an interrupted restoration candidate using the
   * original in-memory acknowledgement receipt.
   *
   * This is not authorization to adopt a session.
   * Durable server commitment and authoritative cookie
   * ownership must still be independently verified.
   */
  acknowledgedSuccessorRecoveryEvidence(
    operationId: string,
    originalRevision: string,
  ) {
    try {
      const receipt = this.receipts.find(
        operationId, originalRevision,
      );

      if (
        receipt === null ||
        receipt.outcome !== 'ACKNOWLEDGED' ||
        !this.receipts.retainsAcknowledgedReceipt(receipt)
      ) {
        return null;
      }

      const identity =
        this.#restorationIdentities.get(receipt);

      if (
        identity === undefined ||
        identity.operationId !== operationId ||
        identity.originalRevision !== originalRevision
      ) {
        return null;
      }

      const stored = this.storage.read();

      if (stored.kind !== 'AVAILABLE') {
        return null;
      }

      const metadata = stored.metadata;
      const original = receipt.candidate;
      const operation = metadata.operation;
      const refresh = metadata.refresh;
      const previousRefresh = original.refresh;

      if (
        operation === null ||
        refresh === null ||
        previousRefresh === null ||
        original.operation !== null ||
        original.preparation != null ||
        metadata.preparation != null ||
        previousRefresh.generation !== '0' ||
        metadata.version !== original.version ||
        metadata.context.slot !== original.context.slot ||
        metadata.context.expiresAt !== original.context.expiresAt ||
        refresh.expiresAt !== previousRefresh.expiresAt
      ) {
        return null;
      }

      const candidate = selectRestorationSuccessorCandidate(
        operationId,
        originalRevision,
        operation.id,
        operation.kind,
        metadata.context.revision,
        refresh.generation,
      );

      if (
        candidate === null ||
        candidate.preparedRevision !== original.context.revision
      ) {
        return null;
      }

      if (
        candidate.localPhase === 'PREPARED_REVISION' &&
        refresh.slot !== previousRefresh.slot
      ) {
        return null;
      }

      if (
        candidate.localPhase === 'COMMITTED_REVISION' &&
        refresh.slot === previousRefresh.slot
      ) {
        return null;
      }

      const now = this.now();

      const expirations = [
        metadata.context.expiresAt,
        refresh.expiresAt,
        operation.expiresAt,
      ].map(value => Date.parse(value));

      if (
        !Number.isFinite(now) ||
        expirations.some(
          expiresAt =>
            !Number.isFinite(expiresAt) ||
            expiresAt <= now,
        ) ||
        this.receipts.find(
          operationId, originalRevision,
        ) !== receipt ||
        !this.receipts.retainsAcknowledgedReceipt(receipt)
      ) {
        return null;
      }

      return Object.freeze({
        metadata,
        originalMetadata: original,
        candidate,
        predecessor: Object.freeze({
          operationId: identity.operationId,
          userId: identity.userId,
          sessionId: identity.sessionId,
        }),
      });
    } catch {
      return null;
    }
  }

  acknowledgedRestorationEvidence(
    operationId: string,
    originalRevision: string,
  ) {
    try {
      const receipt = this.receipts.find(
        operationId, originalRevision,
      );

      if (
        receipt === null ||
        receipt.outcome !== 'ACKNOWLEDGED'
      ) {
        return null;
      }

      const identity =
        this.#restorationIdentities.get(receipt);

      if (
        identity === undefined ||
        identity.operationId !== operationId ||
        identity.originalRevision !== originalRevision
      ) {
        return null;
      }

      const stored = this.storage.read();

      if (
        stored.kind !== 'AVAILABLE' ||
        !this.receipts.matchesCandidate(
          receipt, stored.metadata,
        ) ||
        receipt.candidate.operation !== null ||
        receipt.candidate.preparation != null ||
        receipt.candidate.refresh?.generation !== '0'
      ) {
        return null;
      }

      const now = this.now();

      if (
        !Number.isFinite(now) ||
        now >= Date.parse(
          receipt.candidate.refresh.expiresAt,
        ) ||
        this.receipts.find(
          operationId, originalRevision,
        ) !== receipt
      ) {
        return null;
      }

      return Object.freeze({
        metadata: receipt.candidate,
        predecessor: Object.freeze({
          operationId: identity.operationId,
          userId: identity.userId,
          sessionId: identity.sessionId,
        }),
      });
    } catch {
      return null;
    }
  }

  private retainRestorationIdentity(
    operationId: string,
    originalRevision: string,
    response: Readonly<{
      userId: string;
      sessionId: string;
    }>,
  ): boolean {
    const validId = (value: unknown): boolean =>
      typeof value === 'string' &&
      value.length === 36 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(value);

    if (
      !validId(operationId) ||
      !validId(response.userId) ||
      !validId(response.sessionId)
    ) {
      return false;
    }

    const receipt = this.receipts.find(
      operationId, originalRevision,
    );

    if (
      receipt === null ||
      receipt.outcome !== 'ACKNOWLEDGED'
    ) {
      return false;
    }

    const current = this.#restorationIdentities.get(receipt);

    if (current !== undefined) {
      return (
        current.operationId === operationId &&
        current.originalRevision === originalRevision &&
        current.userId === response.userId &&
        current.sessionId === response.sessionId
      );
    }

    this.#restorationIdentities.set(
      receipt,
      Object.freeze({
        operationId,
        originalRevision,
        userId: response.userId,
        sessionId: response.sessionId,
      }),
    );

    return true;
  }

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Readonly<{
      publish(): boolean;
    }>,
    private readonly api: Pick<
      CoordinatedAuthApiService,
      'status' | 'acknowledge' | 'reconcileSession'
    >,
    private readonly now: () => number = Date.now,
    private readonly receipts =
      new BrowserEmailCompletionReceiptStore(now),
  ) {}

  reconcile(
    operationId: string,
    expectedContextRevision?: string,
  ) {
    return this.execute(
      operationId, false, expectedContextRevision,
    );
  }

  acknowledgeAndReconcile(
    operationId: string,
    expectedContextRevision?: string,
  ) {
    return this.execute(
      operationId, true, expectedContextRevision,
    );
  }

  private execute(
    operationId: string,
    allowAcknowledgement: boolean,
    expectedContextRevision?: string,
  ): Promise<
    BrowserAuthLockResult<SessionMetadataReconciliationResult>
  > {
    return this.lock.run(async () => {

      if (this.receipts.hasUnresolvedReceipt()) {
        if (
          expectedContextRevision === undefined
        ) {
          return this.required();
        }

        const receipt = this.receipts.find(
          operationId, expectedContextRevision,
        );

        if (
          receipt === null ||
          receipt.outcome !== 'ACKNOWLEDGED'
        ) {
          return this.required();
        }

        const stored = this.storage.read();

        if (stored.kind !== 'AVAILABLE') {
          return this.required();
        }

        if (
          this.receipts.matchesCandidate(
            receipt, stored.metadata,
          )
        ) {
          const reference = Object.freeze({
            ...operationReference(receipt.original),
            contextRevision: receipt.finalRevision,
          });

          const verified = await firstValueFrom(
            this.api.status(reference, 'EMAIL_LOGIN'),
          );

          if (
            verified.outcome !== 'ACKNOWLEDGED' ||
            !hasAuthoritativeStatusRevision(
              'EMAIL_LOGIN',
              verified.outcome,
              receipt.finalRevision,
              verified.originalRevision,
              verified.contextRevision,
            ) ||
            verified.originalRevision !==
              receipt.original.context.revision ||
            verified.contextRevision !== receipt.finalRevision
          ) {
            return this.required();
          }

          // Revalidate authoritative session metadata.
          // An acknowledged operation alone does not prove
          // that the retained refresh metadata is still valid.
          const response = await firstValueFrom(
            this.api.reconcileSession(
              reference, 'EMAIL_LOGIN',
            ),
          );

          if (
            response.operationId !== operationId ||
            response.contextRevision !== receipt.finalRevision
          ) {
            return this.required();
          }

          let authoritative: BrowserCoordinationMetadata;

          try {
            authoritative = acceptReconciledSessionMetadata(
              receipt.original,
              response,
              this.now(),
            );
          } catch {
            return this.required();
          }

          if (
            !sameBrowserMetadata(
              authoritative, receipt.candidate,
            )
          ) {
            return this.required();
          }

          if (
            !this.retainRestorationIdentity(
              operationId,
              expectedContextRevision,
              response,
            )
          ) {
            return this.required();
          }

          // Ensure the operation remains acknowledged after
          // the independent session metadata verification.
          const confirmedStatus = await firstValueFrom(
            this.api.status(reference, 'EMAIL_LOGIN'),
          );

          const latest = this.storage.read();

          if (
            confirmedStatus.outcome !== 'ACKNOWLEDGED' ||
            !hasAuthoritativeStatusRevision(
              'EMAIL_LOGIN',
              confirmedStatus.outcome,
              receipt.finalRevision,
              confirmedStatus.originalRevision,
              confirmedStatus.contextRevision,
            ) ||
            confirmedStatus.originalRevision !==
              receipt.original.context.revision ||
            confirmedStatus.contextRevision !== receipt.finalRevision ||
            latest.kind !== 'AVAILABLE' ||
            !this.receipts.matchesCandidate(
              receipt, latest.metadata,
            ) ||
            !this.notification.publish()
          ) {
            return this.required();
          }

          const confirmed = this.storage.read();

          if (
            confirmed.kind !== 'AVAILABLE' ||
            !this.receipts.matchesCandidate(
              receipt, confirmed.metadata,
            )
          ) {
            return this.required();
          }

          return Object.freeze({
            kind: 'SESSION_METADATA_RECONCILED' as const,
            operationId,
            contextRevision: receipt.finalRevision,
          });
        }

        if (
          !sameBrowserMetadata(
            receipt.original, stored.metadata,
          )
        ) {
          return this.required();
        }
      }

      const metadata = this.current();

      if (
        metadata === null ||
        metadata.operation === null ||
        metadata.operation.id !== operationId ||
        metadata.operation.kind === 'GOOGLE_CHALLENGE' ||
        (
          expectedContextRevision !== undefined &&
          (
            metadata.operation.kind !== 'EMAIL_LOGIN' ||
            metadata.context.revision !== expectedContextRevision
          )
        )
      ) {
        return this.required();
      }

      const kind = metadata.operation.kind;
      const original = operationReference(metadata);

      const status = await firstValueFrom(
        this.api.status(original, kind),
      );

      if (
        !this.matches(metadata) ||
        !hasAuthoritativeStatusRevision(
          kind,
          status.outcome,
          metadata.context.revision,
          status.originalRevision,
          status.contextRevision,
        )
      ) {
        return this.required();
      }

      if (
        expectedContextRevision !== undefined &&
        (
          (
            status.outcome !== 'SESSION_COMMITTED' &&
            status.outcome !== 'ACKNOWLEDGED'
          ) ||
          BigInt(status.contextRevision) !==
            BigInt(expectedContextRevision) + 1n
        )
      ) {
        return this.required();
      }

      const reference = Object.freeze({
        ...original,
        contextRevision: status.contextRevision,
      });

      if (status.outcome === 'SESSION_COMMITTED') {
        if (!allowAcknowledgement) {
          return this.required();
        }

        const acknowledgement = await firstValueFrom(
          this.api.acknowledge(reference, kind),
        );

        if (
          !this.matches(metadata) ||
          acknowledgement.acknowledged !== true ||
          acknowledgement.outcome !== 'SESSION'
        ) {
          return this.required();
        }

        const verified = await firstValueFrom(
          this.api.status(reference, kind),
        );

        if (
          !this.matches(metadata) ||
          verified.outcome !== 'ACKNOWLEDGED' ||
          !hasAuthoritativeStatusRevision(
            kind,
            verified.outcome,
            metadata.context.revision,
            verified.originalRevision,
            verified.contextRevision,
          ) ||
          verified.originalRevision !== status.originalRevision ||
          verified.contextRevision !== reference.contextRevision
        ) {
          return this.required();
        }
      } else if (status.outcome !== 'ACKNOWLEDGED') {
        return this.required();
      }

      const response = await firstValueFrom(
        this.api.reconcileSession(reference, kind),
      );

      if (
        !this.matches(metadata) ||
        response.operationId !== operationId ||
        response.contextRevision !== reference.contextRevision
      ) {
        return this.required();
      }

      const verified = await firstValueFrom(
        this.api.status(reference, kind),
      );

      if (
        !this.matches(metadata) ||
        verified.outcome !== 'ACKNOWLEDGED' ||
        !hasAuthoritativeStatusRevision(
          kind,
          verified.outcome,
          metadata.context.revision,
          verified.originalRevision,
          verified.contextRevision,
        ) ||
        verified.originalRevision !== status.originalRevision ||
        verified.contextRevision !== reference.contextRevision
      ) {
        return this.required();
      }

      let candidate: BrowserCoordinationMetadata;

      try {
        candidate = acceptReconciledSessionMetadata(
          metadata,
          response,
          this.now(),
        );
      } catch {
        return this.required();
      }

      if (
        expectedContextRevision !== undefined &&
        this.receipts.retain(
          metadata, candidate, 'ACKNOWLEDGED',
        ) === null
      ) {
        return this.required();
      }

      if (
        expectedContextRevision !== undefined &&
        !this.retainRestorationIdentity(
          operationId,
          expectedContextRevision,
          response,
        )
      ) {
        return this.required();
      }

      if (
        !this.matches(metadata) ||
        this.storage.write(candidate) !== 'SAVED'
      ) {
        return this.required();
      }

      if (!this.notification.publish()) {
        return this.required();
      }

      const stored = this.storage.read();
      const now = this.now();

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserMetadata(stored.metadata, candidate) ||
        !Number.isFinite(now) ||
        now >= Date.parse(candidate.context.expiresAt) ||
        now >= Date.parse(metadata.operation.expiresAt)
      ) {
        return this.required();
      }

      return Object.freeze({
        kind: 'SESSION_METADATA_RECONCILED' as const,
        operationId,
        contextRevision: response.contextRevision,
      });
    });
  }

  private current(): BrowserCoordinationMetadata | null {
    const stored = this.storage.read();

    if (stored.kind !== 'AVAILABLE') {
      return null;
    }

    const metadata = stored.metadata;
    const now = this.now();

    if (
      metadata.operation === null ||
      metadata.preparation != null ||
      BigInt(metadata.context.revision) < 1n ||
      !Number.isFinite(now) ||
      now >= Date.parse(metadata.context.expiresAt) ||
      now >= Date.parse(metadata.operation.expiresAt)
    ) {
      return null;
    }

    return metadata;
  }

  private matches(expected: BrowserCoordinationMetadata) {
    const current = this.current();

    return current !== null &&
      sameBrowserMetadata(current, expected);
  }

  private validRevision(previous: string, next: unknown) {
    if (
      typeof next !== 'string' ||
      next.length > 19 ||
      !/^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(next) ||
      BigInt(next) > 9223372036854775807n
    ) {
      return false;
    }

    const before = BigInt(previous);
    const after = BigInt(next);

    return after >= 2n &&
      (after === before || after === before + 1n);
  }

  private required(): SessionMetadataReconciliationResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}

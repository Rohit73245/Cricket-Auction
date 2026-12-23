import { firstValueFrom } from 'rxjs';

import {
  BrowserEmailCompletionReceiptStore,
  type EmailCompletionReceipt,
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
  acceptFailedEmailLoginMetadata,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

export type EmailLoginFailureFinalizationResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'FAILURE_FINALIZED';
      operationId: string;
      contextRevision: string;
    }>;

/**
 * Non-destructive finalization of an exact email-login
 * operation.
 *
 * The server remains authoritative. No authentication
 * replay, credential issuance, session adoption,
 * unrelated revocation or restriction release.
 */
export class BrowserEmailLoginFailureFinalization {
  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Readonly<{
      publish(): boolean;
    }>,
    private readonly api: Pick<
      CoordinatedAuthApiService,
      'status' | 'finalizeEmailLoginFailure'
    >,
    private readonly now: () => number = Date.now,
    private readonly receipts =
      new BrowserEmailCompletionReceiptStore(now),
  ) {}

  finalize(
    operationId: string,
    expectedContextRevision?: string,
    retainReceipt: boolean = false,
  ): Promise<
    BrowserAuthLockResult<EmailLoginFailureFinalizationResult>
  > {
    return this.lock.run(async () => {
      if (
        typeof retainReceipt !== 'boolean' ||
        (
          retainReceipt &&
          typeof expectedContextRevision !== 'string'
        )
      ) {
        return this.required();
      }

      const receipt = this.receipts.find(
        operationId, expectedContextRevision,
      );

      if (this.receipts.hasUnresolvedReceipt()) {
        if (
          receipt === null ||
          receipt.outcome !== 'FAILED'
        ) {
          return this.required();
        }

        const stored = this.storage.read();

        if (stored.kind !== 'AVAILABLE') {
          return this.required();
        }

        if (
          sameBrowserMetadata(
            stored.metadata, receipt.candidate,
          )
        ) {
          return this.retryRemovedMarker(
            receipt, retainReceipt,
          );
        }

        if (
          !sameBrowserMetadata(
            stored.metadata, receipt.original,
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
        (
          expectedContextRevision !== undefined &&
          (
            typeof expectedContextRevision !== 'string' ||
            metadata.context.revision !== expectedContextRevision
          )
        )
      ) {
        return this.required();
      }

      const operation = metadata.operation;
      const reference = operationReference(metadata);

      const status = await firstValueFrom(
        this.api.status(reference, 'EMAIL_LOGIN'),
      );

      if (
        !this.matches(metadata) ||
        !hasAuthoritativeStatusRevision(
          'EMAIL_LOGIN',
          status.outcome,
          metadata.context.revision,
          status.originalRevision,
          status.contextRevision,
        ) ||
        status.originalRevision !== reference.contextRevision ||
        status.contextRevision !== reference.contextRevision ||
        (
          status.outcome !== 'PENDING' &&
          status.outcome !== 'FAILED'
        )
      ) {
        return this.required();
      }

      if (status.outcome === 'PENDING') {
        // Existing receipts represent previously verified
        // terminal failure. Never repeat a mutation when
        // that authoritative evidence is contradicted.
        if (receipt !== null) {
          return this.required();
        }

        const response = await firstValueFrom(
          this.api.finalizeEmailLoginFailure(reference),
        );

        if (
          !this.matches(metadata) ||
          response.outcome !== 'FAILED' ||
          response.contextRevision !==
            reference.contextRevision
        ) {
          return this.required();
        }
      }

      // Independently verify the durable terminal state.
      // An HTTP error or missing response is not evidence
      // that authentication failed without committing.
      const verified = await firstValueFrom(
        this.api.status(reference, 'EMAIL_LOGIN'),
      );

      if (
        !this.matches(metadata) ||
        !hasAuthoritativeStatusRevision(
          'EMAIL_LOGIN',
          verified.outcome,
          metadata.context.revision,
          verified.originalRevision,
          verified.contextRevision,
        ) ||
        verified.originalRevision !== reference.contextRevision ||
        verified.outcome !== 'FAILED' ||
        verified.contextRevision !==
          reference.contextRevision
      ) {
        return this.required();
      }

      let candidate: BrowserCoordinationMetadata;

      try {
        candidate = acceptFailedEmailLoginMetadata(
          metadata,
          {
            operationId,
            outcome: verified.outcome,
            contextRevision: verified.contextRevision,
          },
          this.now(),
        );
      } catch {
        return this.required();
      }

      if (!this.matches(metadata)) {
        return this.required();
      }

      // Retain the exact reference before a potentially
      // committed but unconfirmed storage write.
      const completion = this.receipts.retain(
        metadata, candidate, 'FAILED',
      );

      if (completion === null) {
        return this.required();
      }

      if (this.storage.write(candidate) !== 'SAVED') {
        return this.required();
      }

      // An uncertain notification or write must never
      // trigger a compensating overwrite of metadata.
      if (!this.notification.publish()) {
        return this.required();
      }

      const stored = this.storage.read();
      const now = this.now();

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserMetadata(stored.metadata, candidate) ||
        !Number.isSafeInteger(now) ||
        now < 0 ||
        now >= Date.parse(candidate.context.expiresAt) ||
        now >= Date.parse(operation.expiresAt)
      ) {
        return this.required();
      }

      if (
        !retainReceipt &&
        !this.receipts.acknowledge(completion)
      ) {
        return this.required();
      }

      return Object.freeze({
        kind: 'FAILURE_FINALIZED' as const,
        operationId,
        contextRevision: reference.contextRevision,
      });
    });
  }

  private async retryRemovedMarker(
    receipt: EmailCompletionReceipt,
    retainReceipt: boolean,
  ): Promise<EmailLoginFailureFinalizationResult> {
    // Called only while holding the browser lock.
    const current = (): boolean => {
      const stored = this.storage.read();

      return stored.kind === 'AVAILABLE' &&
        this.receipts.matchesCandidate(
          receipt, stored.metadata,
        );
    };

    if (!current()) {
      return this.required();
    }

    const reference = operationReference(receipt.original);

    // A missing marker is never authoritative evidence.
    // Retry only the read-only status endpoint.
    const verified = await firstValueFrom(
      this.api.status(reference, 'EMAIL_LOGIN'),
    );

    if (
      !current() ||
      !hasAuthoritativeStatusRevision(
        'EMAIL_LOGIN',
        verified.outcome,
        receipt.original.context.revision,
        verified.originalRevision,
        verified.contextRevision,
      ) ||
      verified.originalRevision !==
        receipt.original.context.revision ||
      verified.outcome !== 'FAILED' ||
      verified.contextRevision !== receipt.finalRevision
    ) {
      return this.required();
    }

    // Never restore or overwrite removed metadata.
    if (!this.notification.publish() || !current()) {
      return this.required();
    }

    if (
      !retainReceipt &&
      !this.receipts.acknowledge(receipt)
    ) {
      return this.required();
    }

    return Object.freeze({
      kind: 'FAILURE_FINALIZED' as const,
      operationId: receipt.operationId,
      contextRevision: receipt.finalRevision,
    });
  }

  /**
   * Memory-only cleanup following confirmed restriction
   * release by the owning recovery service.
   *
   * This method is not authorization to release a
   * restriction and performs no server or storage mutation.
   */
  /**
   * Non-destructive verification of retained completion
   * evidence against current browser metadata.
   *
   * The owning recovery service must separately verify
   * its runtime and authentication ownership.
   */
  confirmReceipt(
    operationId: string,
    contextRevision: string,
  ): boolean {
    try {
      const receipt = this.receipts.find(
        operationId, contextRevision,
      );

      if (
        receipt === null ||
        receipt.outcome !== 'FAILED' ||
        receipt.finalRevision !== contextRevision
      ) {
        return false;
      }

      const stored = this.storage.read();

      return stored.kind === 'AVAILABLE' &&
        this.receipts.matchesCandidate(
          receipt, stored.metadata,
        );
    } catch {
      return false;
    }
  }

  acknowledgeReceipt(
    operationId: string,
    contextRevision: string,
  ): boolean {
    const receipt = this.receipts.find(
      operationId, contextRevision,
    );

    if (
      receipt === null ||
      receipt.outcome !== 'FAILED' ||
      receipt.finalRevision !== contextRevision
    ) {
      return false;
    }

    const stored = this.storage.read();

    return stored.kind === 'AVAILABLE' &&
      this.receipts.matchesCandidate(
        receipt, stored.metadata,
      ) &&
      this.receipts.acknowledge(receipt);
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
      metadata.operation.kind !== 'EMAIL_LOGIN' ||
      metadata.preparation != null ||
      BigInt(metadata.context.revision) < 1n ||
      !Number.isSafeInteger(now) ||
      now < 0 ||
      now >= Date.parse(metadata.context.expiresAt) ||
      now >= Date.parse(metadata.operation.expiresAt)
    ) {
      return null;
    }

    return metadata;
  }

  private matches(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.current();

    return current !== null &&
      sameBrowserMetadata(current, expected);
  }

  private required(): EmailLoginFailureFinalizationResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}

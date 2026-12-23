import { firstValueFrom } from 'rxjs';

import {
  BrowserAuthLock,
  type BrowserAuthLockResult,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  BrowserEmailCompletionReceiptStore,
} from './browser-email-completion-receipt';

import {
  operationReference,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

export type EmailCompletionBoundaryResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'RELEASED_CLEANUP_UNCONFIRMED';
      operationId: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'COMPLETION_CONFIRMED';
      operationId: string;
      contextRevision: string;
      outcome: 'FAILED' | 'RECOVERED';
    }>;

export class BrowserEmailCompletionBoundary {
  #verificationSequence = 0n;

  #confirmedReceipt: ReturnType<
    BrowserEmailCompletionReceiptStore['find']
  > = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly receipts: BrowserEmailCompletionReceiptStore,
    private readonly api: Pick<
      CoordinatedAuthApiService, 'status'
    >,
  ) {}

  /**
   * Verify authoritative completion without releasing
   * recovery ownership or consuming its receipt.
   */
  async verifyCompletion(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): Promise<BrowserAuthLockResult<EmailCompletionBoundaryResult>> {
    const sequence = ++this.#verificationSequence;
    this.#confirmedReceipt = null;

    const verificationCurrent = (): boolean => (
      sequence === this.#verificationSequence &&
      isCurrent()
    );

    try {
      const receipt = this.receipts.find(
        operationId, originalRevision,
      );

      const result = await this.complete(
        operationId,
        originalRevision,
        verificationCurrent,
        verificationCurrent,
        true,
      );

      if (sequence !== this.#verificationSequence) {
        return Object.freeze({
          kind: 'UNCONFIRMED' as const,
        });
      }

      if (
        result.kind !== 'COMPLETED' ||
        result.value.kind !== 'COMPLETION_CONFIRMED'
      ) {
        return result;
      }

      if (
        receipt === null ||
        receipt.operationId !== operationId ||
        receipt.originalRevision !== originalRevision ||
        result.value.operationId !== operationId ||
        result.value.contextRevision !== receipt.finalRevision ||
        result.value.outcome !== receipt.outcome ||
        !verificationCurrent() ||
        this.receipts.find(
          operationId, originalRevision,
        ) !== receipt
      ) {
        return Object.freeze({
          kind: 'UNCONFIRMED' as const,
        });
      }

      const stored = this.storage.read();

      if (
        stored.kind !== 'AVAILABLE' ||
        !this.receipts.matchesCandidate(
          receipt, stored.metadata,
        ) ||
        !verificationCurrent()
      ) {
        return Object.freeze({
          kind: 'UNCONFIRMED' as const,
        });
      }

      this.#confirmedReceipt = receipt;

      return result;
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }
  }

  /**
   * Consume exact locally confirmed completion evidence.
   * This does not authorize authentication or release
   * recovery ownership.
   */
  consumeConfirmedReceipt(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): boolean {
    try {
      const receipt = this.#confirmedReceipt;
      const sequence = this.#verificationSequence;

      if (
        receipt === null ||
        !this.hasConfirmedReceipt(
          operationId, originalRevision, isCurrent,
        ) ||
        this.#confirmedReceipt !== receipt ||
        sequence !== this.#verificationSequence ||
        !isCurrent()
      ) {
        return false;
      }

      if (
        this.#confirmedReceipt !== receipt ||
        sequence !== this.#verificationSequence ||
        this.receipts.find(
          operationId, originalRevision,
        ) !== receipt
      ) {
        return false;
      }

      const consumed =
        this.receipts.consumeAfterVerifiedRelease(receipt);

      if (!consumed) {
        return false;
      }

      this.#confirmedReceipt = null;
      ++this.#verificationSequence;

      return true;
    } catch {
      return false;
    }
  }

  hasConfirmedReceipt(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): boolean {
    try {
      const receipt = this.#confirmedReceipt;

      if (
        receipt === null ||
        !isCurrent() ||
        receipt.operationId !== operationId ||
        receipt.originalRevision !== originalRevision ||
        this.receipts.find(
          operationId, originalRevision,
        ) !== receipt
      ) {
        return false;
      }

      const stored = this.storage.read();

      return (
        stored.kind === 'AVAILABLE' &&
        this.receipts.matchesCandidate(
          receipt, stored.metadata,
        ) &&
        isCurrent()
      );
    } catch {
      return false;
    }
  }

  complete(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
    release: () => boolean,
    retainReceipt = false,
  ): Promise<
    BrowserAuthLockResult<EmailCompletionBoundaryResult>
  > {
    return this.lock.run(async () => {
      try {
        if (
          typeof retainReceipt !== 'boolean' ||
          !isCurrent()
        ) {
          return this.required();
        }

        const receipt = this.receipts.find(
          operationId, originalRevision,
        );

        if (
          receipt === null ||
          receipt.operationId !== operationId ||
          receipt.originalRevision !== originalRevision ||
          (
            receipt.outcome !== 'FAILED' &&
            receipt.outcome !== 'RECOVERED'
          )
        ) {
          return this.required();
        }

        const stored = this.storage.read();

        if (
          stored.kind !== 'AVAILABLE' ||
          !this.receipts.matchesCandidate(
            receipt, stored.metadata,
          )
        ) {
          return this.required();
        }

        const reference = Object.freeze({
          ...operationReference(receipt.original),
          contextRevision: receipt.finalRevision,
        });

        const verified = await firstValueFrom(
          this.api.status(reference, 'EMAIL_LOGIN'),
        );

        if (
          verified.outcome !== receipt.outcome ||
          !hasAuthoritativeStatusRevision(
            'EMAIL_LOGIN',
            verified.outcome,
            receipt.finalRevision,
            verified.originalRevision,
            verified.contextRevision,
          ) ||
          verified.originalRevision !==
            receipt.original.context.revision ||
          verified.contextRevision !== receipt.finalRevision ||
          !isCurrent()
        ) {
          return this.required();
        }

        const latest = this.storage.read();

        if (
          latest.kind !== 'AVAILABLE' ||
          !this.receipts.matchesCandidate(
            receipt, latest.metadata,
          ) ||
          !isCurrent()
        ) {
          return this.required();
        }

        // The owning service must perform its final ownership
        // validation and synchronous release in this callback.
        // No asynchronous work is permitted at this boundary.
        if (release() !== true) {
          return this.required();
        }

        // Coordinated ownership may retain the exact
        // receipt until the outer lock result is confirmed.
        // Retention does not authorize another operation.
        if (retainReceipt) {
          return Object.freeze({
            kind: 'COMPLETION_CONFIRMED' as const,
            operationId,
            contextRevision: receipt.finalRevision,
            outcome: receipt.outcome,
          });
        }

        let acknowledged = false;

        try {
          acknowledged =
            this.receipts.consumeAfterVerifiedRelease(receipt) === true;
        } catch {
          acknowledged = false;
        }

        if (!acknowledged) {
          return Object.freeze({
            kind: 'RELEASED_CLEANUP_UNCONFIRMED' as const,
            operationId,
            contextRevision: receipt.finalRevision,
          });
        }

        return Object.freeze({
          kind: 'COMPLETION_CONFIRMED' as const,
          operationId,
          contextRevision: receipt.finalRevision,
          outcome: receipt.outcome,
        });
      } catch {
        return this.required();
      }
    });
  }

  private required(): EmailCompletionBoundaryResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}

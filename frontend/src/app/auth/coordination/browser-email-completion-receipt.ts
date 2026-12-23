import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

export type EmailCompletionOutcome =
  | 'FAILED'
  | 'ACKNOWLEDGED'
  | 'RECOVERED';

export type EmailCompletionReceipt = Readonly<{
  operationId: string;
  originalRevision: string;
  finalRevision: string;
  outcome: EmailCompletionOutcome;
  original: BrowserCoordinationMetadata;
  candidate: BrowserCoordinationMetadata;
  expiresAt: number;
}>;

const MAX_REVISION = 9223372036854775807n;

function revision(value: unknown): bigint | null {
  if (
    typeof value !== 'string' ||
    value.length > 19 ||
    !/^[1-9][0-9]*$(?![\\s\\S])/.test(value)
  ) {
    return null;
  }

  const parsed = BigInt(value);
  return parsed <= MAX_REVISION ? parsed : null;
}

/**
 * Memory-only completion evidence.
 *
 * This store does not perform server requests, write metadata,
 * adopt sessions or release authentication restrictions.
 *
 * Its caller must independently verify authoritative server
 * state while holding the browser coordination lock.
 */
export class BrowserEmailCompletionReceiptStore {
  #receipt: EmailCompletionReceipt | null = null;

  constructor(
    private readonly now: () => number = Date.now,
  ) {}

  private live(receipt: EmailCompletionReceipt): boolean {
    const now = this.now();

    return Number.isSafeInteger(now) &&
      now >= 0 &&
      now < receipt.expiresAt;
  }

  retain(
    original: BrowserCoordinationMetadata,
    candidate: BrowserCoordinationMetadata,
    outcome: EmailCompletionOutcome,
  ): EmailCompletionReceipt | null {
    try {
      original = parseBrowserCoordinationMetadata(original);
      candidate = parseBrowserCoordinationMetadata(candidate);

      if (
        original.operation === null ||
        original.operation.kind !== 'EMAIL_LOGIN' ||
        original.preparation != null ||
        candidate.operation !== null ||
        candidate.preparation != null ||
        original.version !== candidate.version ||
        original.context.slot !== candidate.context.slot ||
        (
          outcome !== 'ACKNOWLEDGED' &&
          original.context.expiresAt !== candidate.context.expiresAt
        )
      ) {
        return null;
      }

      const before = revision(original.context.revision);
      const after = revision(candidate.context.revision);

      if (before === null || after === null) {
        return null;
      }

      const advance =
        outcome === 'FAILED' ? 0n :
        outcome === 'ACKNOWLEDGED' ? 1n :
        outcome === 'RECOVERED' ? 2n :
        null;

      if (advance === null || after !== before + advance) {
        return null;
      }

      if (
        (outcome === 'RECOVERED' && candidate.refresh !== null) ||
        (outcome === 'ACKNOWLEDGED' && candidate.refresh === null)
      ) {
        return null;
      }

      if (outcome === 'ACKNOWLEDGED') {
        const refresh = candidate.refresh;

        if (
          refresh === null ||
          refresh.generation !== '0' ||
          refresh.expiresAt !== candidate.context.expiresAt ||
          refresh.slot === original.operation.slot ||
          refresh.slot === original.context.slot ||
          (
            original.refresh !== null &&
            refresh.slot === original.refresh.slot
          )
        ) {
          return null;
        }
      }

      if (outcome === 'FAILED') {
        const expected = {
          ...original,
          operation: null,
        };

        if (!sameBrowserMetadata(expected, candidate)) {
          return null;
        }
      }

      // Copy metadata into private, immutable snapshots.
      const originalCopy = original;
      const candidateCopy = candidate;

      if (
        !sameBrowserMetadata(original, originalCopy) ||
        !sameBrowserMetadata(candidate, candidateCopy)
      ) {
        return null;
      }

      const expiresAt = Math.min(
        Date.parse(original.context.expiresAt),
        Date.parse(original.operation.expiresAt),
        Date.parse(candidate.context.expiresAt),
      );

      if (!Number.isFinite(expiresAt)) {
        return null;
      }

      const receipt: EmailCompletionReceipt = Object.freeze({
        operationId: original.operation.id,
        originalRevision: original.context.revision,
        finalRevision: candidate.context.revision,
        outcome,
        original: originalCopy,
        candidate: candidateCopy,
        expiresAt,
      });

      if (!this.live(receipt)) {
        return null;
      }

      if (this.#receipt !== null) {
        const existing = this.#receipt;

        if (
          !this.live(existing) ||
          existing.operationId !== receipt.operationId ||
          existing.originalRevision !== receipt.originalRevision ||
          existing.finalRevision !== receipt.finalRevision ||
          existing.outcome !== receipt.outcome ||
          !sameBrowserMetadata(existing.original, receipt.original) ||
          !sameBrowserMetadata(existing.candidate, receipt.candidate)
        ) {
          return null;
        }

        return existing;
      }

      this.#receipt = receipt;
      return receipt;
    } catch {
      return null;
    }
  }

  find(
    operationId: string,
    originalRevision?: string,
  ): EmailCompletionReceipt | null {
    const receipt = this.#receipt;

    if (
      receipt === null ||
      !this.live(receipt) ||
      receipt.operationId !== operationId ||
      (
        originalRevision !== undefined &&
        receipt.originalRevision !== originalRevision
      )
    ) {
      return null;
    }

    return receipt;
  }

  /**
   * Read-only routing hint for an exact retained operation.
   *
   * This does not authorize mutation, authentication,
   * receipt consumption or restriction release.
   */
  completionOutcome(
    operationId: string,
    originalRevision: string,
  ): EmailCompletionOutcome | null {
    try {
      return this.find(
        operationId,
        originalRevision,
      )?.outcome ?? null;
    } catch {
      return null;
    }
  }

  matchesCandidate(
    receipt: EmailCompletionReceipt,
    current: BrowserCoordinationMetadata,
  ): boolean {
    try {
      return this.#receipt === receipt &&
        this.live(receipt) &&
        sameBrowserMetadata(receipt.candidate, current);
    } catch {
      return false;
    }
  }

  /**
   * Verify that the exact captured acknowledged receipt
   * remains retained and within its original lifetime.
   *
   * This is an identity check only. It does not authorize
   * restoration, receipt consumption or ownership release.
   */
  retainsAcknowledgedReceipt(
    receipt: EmailCompletionReceipt,
  ): boolean {
    try {
      return (
        this.#receipt === receipt &&
        receipt.outcome === 'ACKNOWLEDGED' &&
        this.live(receipt)
      );
    } catch {
      return false;
    }
  }

  hasUnresolvedReceipt(): boolean {
    return this.#receipt !== null;
  }

  /**
   * Caller must have independently confirmed completion.
   * Object identity prevents an unrelated receipt from clearing it.
   */
  /**
   * Consume the exact retained receipt after a verified,
   * synchronous ownership release inside the browser lock.
   *
   * This is memory cleanup only. It does not authorize
   * recovery, authentication or restriction release.
   */
  consumeAfterVerifiedRelease(
    receipt: EmailCompletionReceipt,
  ): boolean {
    if (this.#receipt !== receipt) {
      return false;
    }

    this.#receipt = null;
    return true;
  }

  acknowledge(receipt: EmailCompletionReceipt): boolean {
    if (this.#receipt !== receipt || !this.live(receipt)) {
      return false;
    }

    this.#receipt = null;
    return true;
  }
}

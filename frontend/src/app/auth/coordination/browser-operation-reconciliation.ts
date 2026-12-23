import { firstValueFrom } from 'rxjs';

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
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

export interface ExpectedEmailLoginOperation {
  readonly operationId: string;
  readonly contextRevision: string;
}

export type OperationReconciliationResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'OPERATION_STATUS';
      operationId: string;
      outcome:
        | 'PENDING'
        | 'SESSION_COMMITTED'
        | 'ACCOUNT_COMMITTED'
        | 'REPLAY_REVOKED'
        | 'ACKNOWLEDGED'
        | 'RECOVERED'
        | 'HANDED_OFF'
        | 'SUPERSEDED'
        | 'FAILED';
      contextRevision: string;
    }>;

const OUTCOMES = [
  'PENDING',
  'SESSION_COMMITTED',
  'ACCOUNT_COMMITTED',
  'REPLAY_REVOKED',
  'ACKNOWLEDGED',
  'RECOVERED',
  'HANDED_OFF',
  'SUPERSEDED',
  'FAILED',
] as const;

type Outcome = typeof OUTCOMES[number];

function isOutcome(value: unknown): value is Outcome {
  return OUTCOMES.some(outcome => outcome === value);
}

/**
 * Read-only reconciliation of persisted operation references.
 *
 * A status response never establishes authentication,
 * replaces credentials, clears metadata or replays operations.
 */
export class BrowserOperationReconciliation {
  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: Pick<
      CoordinatedAuthApiService, 'status'
    >,
    private readonly now: () => number = Date.now,
  ) {}

  inspect(
    expected?: ExpectedEmailLoginOperation,
  ): Promise<
    BrowserAuthLockResult<OperationReconciliationResult>
  > {
    const identity = expected === undefined
      ? null
      : Object.freeze({
          operationId: expected.operationId,
          contextRevision: expected.contextRevision,
        });

    return this.lock.run(async () => {
      const metadata = this.current();

      if (metadata === null || metadata.operation === null) {
        return this.required();
      }

      const operation = metadata.operation;

      if (
        identity !== null &&
        (
          operation.kind !== 'EMAIL_LOGIN' ||
          operation.id !== identity.operationId ||
          metadata.context.revision !==
            identity.contextRevision
        )
      ) {
        return this.required();
      }

      const response = await firstValueFrom(
        this.api.status(
          operationReference(metadata),
          operation.kind,
        ),
      );

      const latest = this.current();

      if (
        latest === null ||
        !sameBrowserMetadata(latest, metadata) ||
        !isOutcome(response.outcome) ||
        !hasAuthoritativeStatusRevision(
          operation.kind,
          response.outcome,
          metadata.context.revision,
          response.originalRevision,
          response.contextRevision,
        )
      ) {
        return this.required();
      }

      if (
        response.outcome === 'FAILED' &&
        (
          operation.kind !== 'EMAIL_LOGIN' ||
          response.contextRevision !==
            metadata.context.revision
        )
      ) {
        return this.required();
      }

      return Object.freeze({
        kind: 'OPERATION_STATUS' as const,
        operationId: operation.id,
        outcome: response.outcome,
        contextRevision: response.contextRevision,
      });
    });
  }

  private current(): BrowserCoordinationMetadata | null {
    const result = this.storage.read();

    if (result.kind !== 'AVAILABLE') {
      return null;
    }

    const metadata = result.metadata;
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

  private required(): OperationReconciliationResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}

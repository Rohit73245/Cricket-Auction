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
  acceptRecoveredOperationMetadata,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

export type ExplicitRecoveryResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'RECOVERY_FINALIZED';
      operationId: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'RECOVERY_RESPONSE';
      operationId: string;
      outcome:
        | 'RECOVERED'
        | 'CONTINUE_ENROLLMENT'
        | 'ACKNOWLEDGEMENT_REQUIRED';
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'ACKNOWLEDGEMENT_RESPONSE';
      operationId: string;
      outcome: 'SESSION' | 'REVOKED';
      contextRevision: string;
    }>;

export class BrowserOperationRecovery {
  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: Pick<
      CoordinatedAuthApiService,
      'status' | 'recover' | 'acknowledge'
    >,
    private readonly now: () => number = Date.now,
    private readonly receipts =
      new BrowserEmailCompletionReceiptStore(now),
  ) {}

  recover(operationId: string) {
    return this.execute(operationId, 'RECOVER');
  }

  recoverAndFinalize(
    operationId: string,
    notification: Readonly<{ publish(): boolean }>,
    expectedContextRevision?: string,
  ) {
    return this.execute(
      operationId, 'RECOVER', notification,
      expectedContextRevision,
    );
  }

  acknowledge(operationId: string) {
    return this.execute(operationId, 'ACKNOWLEDGE');
  }

  private execute(
    operationId: string,
    action: 'RECOVER' | 'ACKNOWLEDGE',
    notification?: Readonly<{ publish(): boolean }>,
    expectedContextRevision?: string,
  ): Promise<BrowserAuthLockResult<ExplicitRecoveryResult>> {
    return this.lock.run(async () => {

      if (this.receipts.hasUnresolvedReceipt()) {
        if (
          expectedContextRevision === undefined || notification === undefined
        ) {
          return this.required();
        }

        const receipt = this.receipts.find(
          operationId, expectedContextRevision,
        );

        if (
          receipt === null ||
          receipt.outcome !== 'RECOVERED'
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

          const latest = this.storage.read();

          if (
            verified.outcome !== 'RECOVERED' ||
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
            latest.kind !== 'AVAILABLE' ||
            !this.receipts.matchesCandidate(
              receipt, latest.metadata,
            ) ||
            !notification.publish()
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
            kind: 'RECOVERY_FINALIZED' as const,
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

      const operation = metadata.operation;
      const kind = operation.kind;

      if (kind === 'GOOGLE_CHALLENGE') {
        return this.required();
      }

      const original = operationReference(metadata);

      const status = await firstValueFrom(
        this.api.status(original, operation.kind),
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

      // Persisted metadata may represent either the
      // pre-commit or the already committed snapshot.
      // Reject revisions outside both legitimate boundaries
      // before invoking a recovery or acknowledgement mutation.
      const revisionAdvance =
        BigInt(status.contextRevision) -
        BigInt(original.contextRevision);

      const rotation =
        kind === 'SESSION_REFRESH' ||
        kind === 'SESSION_RESTORE';

      if (
        (
          status.outcome === 'ACCOUNT_COMMITTED' &&
          (kind !== 'GOOGLE_ENROLLMENT' ||
            revisionAdvance !== 0n)
        ) ||
        (
          status.outcome === 'SESSION_COMMITTED' &&
          revisionAdvance > 1n
        ) ||
        (
          status.outcome === 'REPLAY_REVOKED' &&
          (!rotation || revisionAdvance > 1n)
        ) ||
        (
          status.outcome === 'RECOVERED' &&
          revisionAdvance > 2n
        )
      ) {
        return this.required();
      }

      if (expectedContextRevision !== undefined) {
        const initial = BigInt(expectedContextRevision);
        const expectedRevision =
          status.outcome === 'SESSION_COMMITTED'
            ? initial + 1n
            : status.outcome === 'RECOVERED'
              ? initial + 2n
              : null;

        if (
          expectedRevision === null ||
          BigInt(status.contextRevision) !== expectedRevision
        ) {
          return this.required();
        }
      }

      const reference = Object.freeze({
        ...original,
        contextRevision: status.contextRevision,
      });

      if (action === 'RECOVER') {
        if (
          status.outcome !== 'SESSION_COMMITTED' &&
          status.outcome !== 'ACCOUNT_COMMITTED' &&
          status.outcome !== 'REPLAY_REVOKED' &&
          status.outcome !== 'RECOVERED'
        ) {
          return this.required();
        }

        if (
          status.outcome === 'ACCOUNT_COMMITTED' &&
          operation.kind !== 'GOOGLE_ENROLLMENT'
        ) {
          return this.required();
        }

        const response = await firstValueFrom(
          this.api.recover(reference, kind),
        );

        if (
          !this.matches(metadata) ||
          !this.validRevision(response.contextRevision)
        ) {
          return this.required();
        }

        const before = BigInt(status.contextRevision);
        const after = BigInt(response.contextRevision);

        switch (response.outcome) {
          case 'CONTINUE_ENROLLMENT':
            if (
              status.outcome !== 'ACCOUNT_COMMITTED' ||
              operation.kind !== 'GOOGLE_ENROLLMENT' ||
              after !== before
            ) {
              return this.required();
            }
            break;

          case 'ACKNOWLEDGEMENT_REQUIRED':
            if (
              status.outcome !== 'SESSION_COMMITTED' ||
              after !== before
            ) {
              return this.required();
            }
            break;

          case 'RECOVERED':
            if (
              status.outcome === 'ACCOUNT_COMMITTED' ||
              after !== (
                status.outcome === 'SESSION_COMMITTED'
                  ? before + 1n
                  : before
              )
            ) {
              return this.required();
            }
            break;

          default:
            return this.required();
        }

        if (
          notification !== undefined &&
          response.outcome === 'RECOVERED'
        ) {
          const candidate = acceptRecoveredOperationMetadata(
            metadata,
            {
              operationId,
              outcome: response.outcome,
              contextRevision: response.contextRevision,
            },
          );

          // Recheck durable server state before removing the
          // operation marker. Never rely on local metadata alone.
          const verified = await firstValueFrom(
            this.api.status(
              {
                ...reference,
                contextRevision: response.contextRevision,
              },
              kind,
            ),
          );

          if (
            verified.outcome !== 'RECOVERED' ||
            !hasAuthoritativeStatusRevision(
              kind,
              verified.outcome,
              metadata.context.revision,
              verified.originalRevision,
              verified.contextRevision,
            ) ||
            verified.originalRevision !== status.originalRevision ||
            verified.contextRevision !== response.contextRevision ||
            !this.matches(metadata)
          ) {
            return this.required();
          }

          if (
            expectedContextRevision !== undefined &&
            this.receipts.retain(
              metadata, candidate, 'RECOVERED',
            ) === null
          ) {
            return this.required();
          }

          if (this.storage.write(candidate) !== 'SAVED') {
            return this.required();
          }

          if (!notification.publish()) {
            return this.required();
          }

          const stored = this.storage.read();
          const now = this.now();

          if (
            stored.kind !== 'AVAILABLE' ||
            !sameBrowserMetadata(stored.metadata, candidate) ||
            !Number.isFinite(now) ||
            now >= Date.parse(candidate.context.expiresAt) ||
            now >= Date.parse(operation.expiresAt)
          ) {
            return this.required();
          }

          return Object.freeze({
            kind: 'RECOVERY_FINALIZED' as const,
            operationId,
            contextRevision: response.contextRevision,
          });
        }

        return Object.freeze({
          kind: 'RECOVERY_RESPONSE' as const,
          operationId,
          outcome: response.outcome,
          contextRevision: response.contextRevision,
        });
      }

      if (
        status.outcome !== 'SESSION_COMMITTED' &&
        status.outcome !== 'REPLAY_REVOKED'
      ) {
        return this.required();
      }

      const response = await firstValueFrom(
        this.api.acknowledge(reference, kind),
      );

      const expectedOutcome =
        status.outcome === 'SESSION_COMMITTED'
          ? 'SESSION'
          : 'REVOKED';

      if (
        !this.matches(metadata) ||
        response.acknowledged !== true ||
        response.outcome !== expectedOutcome
      ) {
        return this.required();
      }

      return Object.freeze({
        kind: 'ACKNOWLEDGEMENT_RESPONSE' as const,
        operationId,
        outcome: response.outcome,
        contextRevision: status.contextRevision,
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

  private matches(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.current();

    return (
      current !== null &&
      sameBrowserMetadata(current, expected)
    );
  }

  private validRevision(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.length <= 19 &&
      /^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(value) &&
      BigInt(value) <= 9223372036854775807n
    );
  }

  private required(): ExplicitRecoveryResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}

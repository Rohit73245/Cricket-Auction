import {
  BrowserRevocationRestriction,
  type RevocationRestrictionOwner,
} from './browser-revocation-restriction.service';

import {
  BrowserLocalRevocationFinalizer,
  type LocalRevocationFinalizationState,
  type LocalRevocationFinalizationOutcome,
} from './browser-local-revocation-finalizer';

import { firstValueFrom } from 'rxjs';

import type { BrowserAuthLock, BrowserAuthLockResult } from './browser-auth-lock';

import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import {
  acceptLogoutPreparationMetadata,
  acceptAcknowledgedLogoutMetadata,
  type BrowserCoordinationMetadata,
  assertCommittedLogoutExecutionMetadata,
  assertLogoutConfirmationMetadata,
  beginLogoutPreparationMetadata,
  logoutOperationReference,
  readLogoutStatusMetadata,
  sameBrowserLogoutMetadata,
  type BrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

/**
 * Internal state access only. No credential is persisted,
 * included in an execution receipt or exposed as public state.
 */
export interface LogoutExecutionState {
  status(): string;
  account(): Readonly<{ id: string }> | null;
  getGeneration(): number;
  getSessionLifecycleId(): number | null;
  getServerSessionId(): string | null;
  getAccessTokenForLogout(): string | null;
}

interface LogoutTarget {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
  readonly signedEvidence: string;
}

type LogoutIdentity = Omit<LogoutTarget, 'signedEvidence'>;

interface LogoutAcknowledgementBinding {
  readonly metadata: BrowserLogoutMetadata;
  readonly identity: LogoutIdentity;
}

export type LogoutAcknowledgedReceipt = Readonly<{
  kind: 'LOGOUT_ACKNOWLEDGED';
  operationId: string;
  originalRevision: string;
  contextRevision: string;
  acknowledgedAt: string;
}>;

export type BrowserLogoutAcknowledgementOutcome =
  | LogoutAcknowledgedReceipt
  | Readonly<{
      kind: 'UNCONFIRMED' | 'SUPERSEDED';
    }>;

interface VerifiedLogoutAcknowledgement {
  readonly binding: LogoutAcknowledgementBinding;
  readonly candidate: BrowserCoordinationMetadata;
  readonly receipt: LogoutAcknowledgedReceipt;
}

export type BrowserLogoutExecutionOutcome =
  | Readonly<{
      kind: 'LOGOUT_COMMITTED';
      operationId: string;
      originalRevision: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'NOT_ELIGIBLE' | 'SUPERSEDED' | 'UNCONFIRMED';
    }>;

type LogoutExecutionApi = Pick<
  CoordinatedAuthApiService,
  'prepareLogout' | 'confirmLogout' | 'executeLogout' | 'logoutStatus' | 'acknowledgeLogout'
>;

function captureTarget(state: LogoutExecutionState): LogoutTarget | null {
  if (state.status() !== 'AUTHENTICATED') {
    return null;
  }

  const generation = state.getGeneration();
  const lifecycleId = state.getSessionLifecycleId();
  const userId = state.account()?.id;
  const sessionId = state.getServerSessionId();
  const signedEvidence = state.getAccessTokenForLogout();

  if (
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    lifecycleId === null ||
    !Number.isSafeInteger(lifecycleId) ||
    lifecycleId < 0 ||
    typeof userId !== 'string' ||
    userId.length === 0 ||
    sessionId === null ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sessionId) ||
    signedEvidence === null ||
    signedEvidence.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/.test(signedEvidence)
  ) {
    return null;
  }

  return Object.freeze({
    generation,
    lifecycleId,
    userId,
    sessionId,
    signedEvidence,
  });
}

function sameTarget(state: LogoutExecutionState, target: LogoutTarget): boolean {
  return (
    state.status() === 'AUTHENTICATED' &&
    state.getGeneration() === target.generation &&
    state.getSessionLifecycleId() === target.lifecycleId &&
    state.account()?.id === target.userId &&
    state.getServerSessionId() === target.sessionId &&
    state.getAccessTokenForLogout() === target.signedEvidence
  );
}

/**
 * Internal, non-activating coordinated logout execution.
 *
 * Uses the existing origin-wide browser lock and the same
 * durable coordination storage used by authentication.
 *
 * Successful execution is not acknowledgement. Neither
 * success nor failure clears local authentication here.
 */
export class BrowserLogoutExecution {
  #restrictionOwner: RevocationRestrictionOwner | null = null;

  readonly #localFinalizer = new BrowserLocalRevocationFinalizer();

  /**
   * Non-secret identity retained independently of the
   * temporary signed-evidence execution target.
   */
  #acknowledgementBinding: LogoutAcknowledgementBinding | null = null;

  /**
   * Verified server acknowledgement retained for an
   * uncertain local persistence completion.
   * Contains no access or refresh credentials.
   */
  #verifiedAcknowledgement: VerifiedLogoutAcknowledgement | null = null;

  /**
   * Private, application-instance-only recovery target.
   *
   * Never written to browser storage. Cleared after verified
   * commit or detected target supersession.
   */
  #pending: Readonly<{
    metadata: BrowserLogoutMetadata;
    target: LogoutTarget;
  }> | null = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: LogoutExecutionApi,
    private readonly newRequestId: () => string | null | undefined,
    private readonly now: () => number = Date.now,
    private readonly restriction = new BrowserRevocationRestriction(),
  ) {}

  async run(
    state: LogoutExecutionState,
  ): Promise<BrowserAuthLockResult<BrowserLogoutExecutionOutcome>> {
    let target: LogoutTarget | null;

    try {
      // Capture before requesting the browser lock.
      target = captureTarget(state);
    } catch {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    if (target === null) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({ kind: 'NOT_ELIGIBLE' }),
      });
    }

    const originalTarget = target;

    return this.lock.run(async (): Promise<BrowserLogoutExecutionOutcome> => {
      if (!sameTarget(state, originalTarget)) {
        return Object.freeze({ kind: 'SUPERSEDED' });
      }

      try {
        return await this.executeLocked(state, originalTarget);
      } catch {
        // Any uncertain outcome retains durable recovery state.
        if (!sameTarget(state, originalTarget)) {
          this.#pending = null;

          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }
    });
  }

  private async executeLocked(
    state: LogoutExecutionState,
    target: LogoutTarget,
  ): Promise<BrowserLogoutExecutionOutcome> {
    if (this.restriction.required()) {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    const stored = this.storage.read();

    if (stored.kind !== 'AVAILABLE') {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    const original = stored.metadata;

    if (
      original.operation !== null ||
      original.preparation != null ||
      original.refresh === null ||
      !this.withinLifetime(original.context.expiresAt) ||
      !this.withinLifetime(original.refresh.expiresAt)
    ) {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    if (!sameTarget(state, target)) {
      return Object.freeze({ kind: 'SUPERSEDED' });
    }

    const requestId = this.newRequestId();

    if (typeof requestId !== 'string') {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    // A newly eligible stable operation must not inherit
    // the previous operation's in-memory recovery target.
    this.#pending = null;

    this.#acknowledgementBinding = null;
    this.#verifiedAcknowledgement = null;

    const marker = beginLogoutPreparationMetadata(original, requestId);

    const owner = this.restriction.claim({
      kind: 'LOGOUT',
      generation: target.generation,
      lifecycleId: target.lifecycleId,
      userId: target.userId,
      sessionId: target.sessionId,
      contextSlot: marker.context.slot,
      originalRevision: marker.context.revision,
      requestId,
    });

    if (owner === null) {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    this.#restrictionOwner = owner;

    // Persist before transmitting the preparation request.
    if (this.storage.beginLogout(original, requestId) !== 'SAVED') {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    this.requireCurrent(state, target, marker);

    const preparation = await firstValueFrom(
      this.api.prepareLogout(
        {
          contextSlot: marker.context.slot,
          contextRevision: marker.context.revision,
        },
        requestId,
      ),
    );

    this.requireCurrent(state, target, marker);

    const attached = acceptLogoutPreparationMetadata(marker, preparation);

    // Retain the exact candidate before attempting persistence.
    // A reported write failure may still have saved the snapshot.
    // Recovery independently verifies the stored candidate.
    this.#pending = Object.freeze({
      metadata: attached,
      target,
    });

    this.#acknowledgementBinding = Object.freeze({
      metadata: attached,
      identity: Object.freeze({
        generation: target.generation,
        lifecycleId: target.lifecycleId,
        userId: target.userId,
        sessionId: target.sessionId,
      }),
    });

    if (this.storage.attachLogout(marker, preparation) !== 'SAVED') {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    this.requireCurrent(state, target, attached);

    if (attached.operation === null) {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    const operationId = attached.operation.id;
    const reference = logoutOperationReference(attached);

    const confirmation = await firstValueFrom(this.api.confirmLogout(reference, operationId));

    this.requireCurrent(state, target, attached);

    assertLogoutConfirmationMetadata(attached, confirmation);

    return this.executeConfirmedLocked(state, target, attached);
  }

  /**
   * Explicit recovery only.
   *
   * The caller identifies the original operation and revision.
   * No newly established session or reconstructed application
   * instance may substitute its credentials.
   *
   * The backend confirmation fence permits confirmation only
   * while the operation remains eligible and PREPARED.
   */
  async resumePending(
    state: LogoutExecutionState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutExecutionOutcome>> {
    const retained = this.#pending;

    if (
      retained === null ||
      retained.metadata.operation?.id !== expectedOperationId ||
      retained.metadata.context.revision !== expectedOriginalRevision
    ) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({ kind: 'UNCONFIRMED' }),
      });
    }

    return this.lock.run(async (): Promise<BrowserLogoutExecutionOutcome> => {
      const original = retained.metadata;
      const target = retained.target;

      try {
        if (this.#pending !== retained) {
          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        if (!sameTarget(state, target)) {
          this.#pending = null;

          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        if (
          original.operation === null ||
          !this.withinLifetime(original.operation.expiresAt) ||
          !this.withinLifetime(original.context.expiresAt) ||
          !this.withinLifetime(original.refresh.expiresAt)
        ) {
          this.#pending = null;

          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        this.requireCurrent(state, target, original);

        const reference = logoutOperationReference(original);

        const operationId = original.operation.id;

        // This is an explicitly requested confirmation
        // attempt, not an automatic transport retry.
        const confirmation = await firstValueFrom(this.api.confirmLogout(reference, operationId));

        this.requireCurrent(state, target, original);

        assertLogoutConfirmationMetadata(original, confirmation);

        // Confirmation alone cannot authorize execution.
        // Obtain an exact authoritative pending outcome.
        const status = await firstValueFrom(this.api.logoutStatus(reference, operationId));

        this.requireCurrent(state, target, original);

        const outcome = readLogoutStatusMetadata(original, status);

        if (outcome === 'LOGOUT_COMMITTED') {
          this.#pending = null;

          return Object.freeze({
            kind: 'LOGOUT_COMMITTED',
            operationId,
            originalRevision: original.context.revision,
            contextRevision: status.contextRevision,
          });
        }

        return await this.executeConfirmedLocked(state, target, original);
      } catch {
        if (!sameTarget(state, target)) {
          this.#pending = null;

          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }
    });
  }

  /**
   * Shared single-execution boundary.
   *
   * Initial execution reaches this boundary after exact
   * confirmation. Explicit resumption additionally requires
   * authoritative PENDING status.
   */
  private async executeConfirmedLocked(
    state: LogoutExecutionState,
    target: LogoutTarget,
    attached: BrowserLogoutMetadata,
  ): Promise<BrowserLogoutExecutionOutcome> {
    this.requireCurrent(state, target, attached);

    if (attached.operation === null) {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    const operationId = attached.operation.id;

    const committed = await firstValueFrom(
      this.api.executeLogout(
        logoutOperationReference(attached),
        attached.refresh.slot,
        target.signedEvidence,
        operationId,
      ),
    );

    this.requireCurrent(state, target, attached);

    assertCommittedLogoutExecutionMetadata(attached, committed);

    // No further execution recovery is necessary once the
    // exact committed receipt has been verified.
    this.#pending = null;

    return Object.freeze({
      kind: 'LOGOUT_COMMITTED',
      operationId,
      originalRevision: attached.context.revision,
      contextRevision: committed.contextRevision,
    });
  }

  /**
   * Explicit acknowledgement of the exact original logout.
   *
   * The backend independently authorizes only a committed
   * or already-acknowledged logout. Therefore a previous
   * status response is not required: a lost acknowledgement
   * response must remain recoverable using the original
   * operation reference.
   *
   * No local authentication credential is cleared here.
   */
  async acknowledgeCommitted(
    state: LogoutExecutionState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutAcknowledgementOutcome>> {
    const binding = this.#acknowledgementBinding;

    if (
      binding === null ||
      binding.metadata.operation?.id !== expectedOperationId ||
      binding.metadata.context.revision !== expectedOriginalRevision
    ) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({
          kind: 'UNCONFIRMED',
        }),
      });
    }

    return this.lock.run(async (): Promise<BrowserLogoutAcknowledgementOutcome> => {
      try {
        if (this.#acknowledgementBinding !== binding) {
          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        if (!this.sameIdentity(state, binding.identity)) {
          this.#pending = null;

          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        // A previous verified acknowledgement and exact
        // final persisted snapshot can resolve uncertainty
        // about the local write without issuing another
        // server mutation.
        const previous = this.#verifiedAcknowledgement;

        if (
          previous !== null &&
          previous.binding === binding &&
          this.hasFinalAcknowledgementSnapshot(previous.candidate)
        ) {
          this.#pending = null;

          return previous.receipt;
        }

        this.requireAcknowledgementCurrent(state, binding);

        const original = binding.metadata;

        if (original.operation === null) {
          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        const response = await firstValueFrom(
          this.api.acknowledgeLogout(logoutOperationReference(original), original.operation.id),
        );

        // Validate the exact authoritative receipt before
        // considering any local metadata transition.
        const candidate = acceptAcknowledgedLogoutMetadata(original, response);

        this.requireAcknowledgementCurrent(state, binding);

        const receipt: LogoutAcknowledgedReceipt = Object.freeze({
          kind: 'LOGOUT_ACKNOWLEDGED',
          operationId: original.operation.id,
          originalRevision: original.context.revision,
          contextRevision: candidate.context.revision,
          acknowledgedAt: response.acknowledgedAt,
        });

        // Save only non-secret acknowledgement evidence
        // before attempting the durable final write.
        this.#verifiedAcknowledgement = Object.freeze({
          binding,
          candidate,
          receipt,
        });

        this.#pending = null;

        if (this.storage.acknowledgeLogout(original, response) !== 'SAVED') {
          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        if (!this.sameIdentity(state, binding.identity)) {
          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        if (!this.hasFinalAcknowledgementSnapshot(candidate)) {
          return Object.freeze({
            kind: 'UNCONFIRMED',
          });
        }

        return receipt;
      } catch {
        if (!this.sameIdentity(state, binding.identity)) {
          this.#pending = null;

          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }
    });
  }

  private sameIdentity(state: LogoutExecutionState, identity: LogoutIdentity): boolean {
    return (
      state.status() === 'AUTHENTICATED' &&
      state.getGeneration() === identity.generation &&
      state.getSessionLifecycleId() === identity.lifecycleId &&
      state.account()?.id === identity.userId &&
      state.getServerSessionId() === identity.sessionId
    );
  }

  private hasFinalAcknowledgementSnapshot(expected: BrowserCoordinationMetadata): boolean {
    const stored = this.storage.read();

    return (
      stored.kind === 'AVAILABLE' && JSON.stringify(stored.metadata) === JSON.stringify(expected)
    );
  }

  private requireAcknowledgementCurrent(
    state: LogoutExecutionState,
    binding: LogoutAcknowledgementBinding,
  ): void {
    const original = binding.metadata;
    const stored = this.storage.readLogout();

    if (
      !this.sameIdentity(state, binding.identity) ||
      stored.kind !== 'AVAILABLE' ||
      !sameBrowserLogoutMetadata(original, stored.metadata) ||
      original.operation === null ||
      !this.withinLifetime(original.context.expiresAt) ||
      !this.withinLifetime(original.operation.expiresAt)
    ) {
      throw new Error('Logout acknowledgement is unconfirmed.');
    }
  }

  /**
   * Finalize only an acknowledgement verified by this
   * application instance. Do not accept public or fabricated
   * acknowledgement receipts.
   */
  finalizeAcknowledged(
    state: LocalRevocationFinalizationState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LocalRevocationFinalizationOutcome>> {
    return this.lock.run(async (): Promise<LocalRevocationFinalizationOutcome> => {
      const verified = this.#verifiedAcknowledgement;

      if (
        verified === null ||
        verified.binding !== this.#acknowledgementBinding ||
        verified.receipt.operationId !== expectedOperationId ||
        verified.receipt.originalRevision !== expectedOriginalRevision
      ) {
        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }

      const finalized = this.#localFinalizer.finalizeLocked(
        state,
        this.storage,
        verified.binding.identity,
        verified.candidate,
        verified,
      );

      if (finalized.kind === 'LOGGED_OUT' && this.#restrictionOwner !== null) {
        this.restriction.releaseFinalized(this.#restrictionOwner);
      }

      return finalized;
    });
  }

  private withinLifetime(expiresAt: string): boolean {
    const now = this.now();
    return Number.isFinite(now) && now < Date.parse(expiresAt);
  }

  private requireCurrent(
    state: LogoutExecutionState,
    target: LogoutTarget,
    expected: BrowserLogoutMetadata,
  ): void {
    const stored = this.storage.readLogout();

    if (
      !sameTarget(state, target) ||
      stored.kind !== 'AVAILABLE' ||
      !sameBrowserLogoutMetadata(stored.metadata, expected) ||
      !this.withinLifetime(expected.context.expiresAt) ||
      !this.withinLifetime(expected.refresh.expiresAt) ||
      (expected.operation !== null && !this.withinLifetime(expected.operation.expiresAt))
    ) {
      throw new Error('Logout execution is unconfirmed.');
    }
  }
}

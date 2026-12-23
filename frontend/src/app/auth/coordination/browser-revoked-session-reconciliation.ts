import {
  BrowserRevocationRestriction,
  type RevocationRestrictionOwner,
} from './browser-revocation-restriction.service';

import {
  BrowserLocalRevocationFinalizer,
  type LocalRevocationFinalizationState,
  type LocalRevocationFinalizationOutcome,
} from './browser-local-revocation-finalizer';

import { firstValueFrom, timeout } from 'rxjs';

import type { BrowserAuthLock, BrowserAuthLockResult } from './browser-auth-lock';

import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import type { BrowserCoordinationMetadata } from './browser-coordination-metadata.policy';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import {
  acceptReconciledRevocationMetadata,
  assertRevocationReconciliationEligible,
} from './browser-revocation-reconciliation.policy';

export interface RevocationReconciliationState {
  status(): string;
  account(): Readonly<{ id: string }> | null;
  getGeneration(): number;
  getSessionLifecycleId(): number | null;
  getServerSessionId(): string | null;

  /**
   * Ordinary unexpired access credential getter.
   */
  getAccessToken(): string | null;

  /**
   * Restricted evidence, available only to the revoked-session
   * reconciliation path after independent revoked-only inspection.
   */
  getAccessTokenForLogout?(): string | null;
}

interface ReconciliationIdentity {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
}

interface ReconciliationAttempt {
  readonly identity: ReconciliationIdentity;
  readonly original: BrowserCoordinationMetadata;
  readonly restricted: boolean;
}

export type RevocationReconciliationReceipt = Readonly<{
  kind: 'REVOCATION_RECONCILED';
  sessionId: string;
  originalRevision: string;
  contextRevision: string;
}>;

interface VerifiedReconciliation {
  readonly attempt: ReconciliationAttempt;
  readonly candidate: BrowserCoordinationMetadata;
  readonly receipt: RevocationReconciliationReceipt;
}

export type BrowserRevocationReconciliationOutcome =
  | RevocationReconciliationReceipt
  | Readonly<{
      kind: 'NOT_ELIGIBLE' | 'SUPERSEDED' | 'UNCONFIRMED';
    }>;

type ReconciliationApi =
  Pick<CoordinatedAuthApiService, 'reconcileRevokedSession'> &
  Partial<Pick<CoordinatedAuthApiService, 'reconcileExpiredRevokedSession'>>;

function captureIdentity(state: RevocationReconciliationState): ReconciliationIdentity | null {
  if (state.status() !== 'AUTHENTICATED') {
    return null;
  }

  const generation = state.getGeneration();
  const lifecycleId = state.getSessionLifecycleId();
  const userId = state.account()?.id;
  const sessionId = state.getServerSessionId();

  if (
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    lifecycleId === null ||
    !Number.isSafeInteger(lifecycleId) ||
    lifecycleId < 0 ||
    typeof userId !== 'string' ||
    userId.length === 0 ||
    sessionId === null ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sessionId)
  ) {
    return null;
  }

  return Object.freeze({
    generation,
    lifecycleId,
    userId,
    sessionId,
  });
}

function sameIdentity(
  first: ReconciliationIdentity,
  second: ReconciliationIdentity | null,
): boolean {
  return (
    second !== null &&
    first.generation === second.generation &&
    first.lifecycleId === second.lifecycleId &&
    first.userId === second.userId &&
    first.sessionId === second.sessionId
  );
}

function sameState(
  state: RevocationReconciliationState,
  expected: ReconciliationIdentity,
): boolean {
  return sameIdentity(expected, captureIdentity(state));
}

function unconfirmed(): BrowserRevocationReconciliationOutcome {
  return Object.freeze({
    kind: 'UNCONFIRMED',
  });
}

/**
 * Internal explicit reconciliation of an already revoked
 * authoritative session.
 *
 * This workflow cannot revoke an active session, refresh
 * credentials or bypass an unresolved operation. Only the exact retained
 * receipt can authorize lock-held local finalization.
 */
export class BrowserRevokedSessionReconciliation {
  #restrictionOwner: RevocationRestrictionOwner | null = null;

  readonly #localFinalizer = new BrowserLocalRevocationFinalizer();

  #attempt: ReconciliationAttempt | null = null;

  #verified: VerifiedReconciliation | null = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: ReconciliationApi,
    private readonly now: () => number = Date.now,
    private readonly restriction = new BrowserRevocationRestriction(),
  ) {}

  async run(
    state: RevocationReconciliationState,
    expectedSessionId: string,
  ): Promise<BrowserAuthLockResult<BrowserRevocationReconciliationOutcome>> {
    let captured: ReconciliationIdentity | null;

    try {
      // Capture before asynchronous lock acquisition.
      captured = captureIdentity(state);
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    if (captured === null) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({
          kind: 'NOT_ELIGIBLE',
        }),
      });
    }

    if (captured.sessionId !== expectedSessionId) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({
          kind: 'SUPERSEDED',
        }),
      });
    }

    const identity = captured;

    return this.lock.run(async (): Promise<BrowserRevocationReconciliationOutcome> => {
      try {
        if (!sameState(state, identity)) {
          return Object.freeze({
            kind: 'SUPERSEDED',
          });
        }

        return await this.reconcileLocked(state, identity);
      } catch {
        return sameState(state, identity)
          ? unconfirmed()
          : Object.freeze({
              kind: 'SUPERSEDED',
            });
      }
    });
  }

  /**
   * Internal automatic path. The caller already holds the shared browser
   * lock and local exclusive operation, with independently verified
   * REVOKED_RECONCILIATION_REQUIRED proof and exact durable snapshot.
   * Never acquires the lock recursively; ambiguous outcomes retain ownership.
   */
  async reconcileAndFinalizeAfterInspectionLocked(
    state: LocalRevocationFinalizationState,
    expectedSessionId: string,
    original: BrowserCoordinationMetadata,
    eligible: () => boolean,
    current: () => boolean,
    expiredEvidence?: string,
  ): Promise<LocalRevocationFinalizationOutcome> {
    const failed = () => Object.freeze({ kind: 'UNCONFIRMED' as const });
    try {
      const identity = captureIdentity(state);
      const stored = this.storage.read();
      if (
        !identity ||
        identity.sessionId !== expectedSessionId ||
        !eligible() ||
        !current() ||
        !(
          this.restriction.canInspectCurrentStartup() ||
          this.restriction.canInspectInvalidatedStartup()
        ) ||
        stored.kind !== 'AVAILABLE' ||
        JSON.stringify(stored.metadata) !== JSON.stringify(original) ||
        (expiredEvidence === undefined
          ? state.getAccessToken() === null
          : state.getAccessToken() !== null ||
            state.getAccessTokenForLogout() !== expiredEvidence) ||
        original.refresh === null
      ) {
        return failed();
      }

      const result = await this.reconcileLocked(
        state,
        identity,
        current,
        expiredEvidence,
      );
      if (
        result.kind !== 'REVOCATION_RECONCILED' ||
        result.sessionId !== expectedSessionId ||
        result.originalRevision !== original.context.revision ||
        !sameState(state, identity) ||
        !current() ||
        this.#restrictionOwner === null ||
        !this.restriction.ownsAutomaticReconciliation(this.#restrictionOwner)
      ) {
        return failed();
      }

      return this.finalizeLocked(state, expectedSessionId, original.context.revision);
    } catch {
      return failed();
    }
  }

  private async reconcileLocked(
    state: RevocationReconciliationState,
    identity: ReconciliationIdentity,
    automaticCurrent?: () => boolean,
    expiredEvidence?: string,
  ): Promise<BrowserRevocationReconciliationOutcome> {
    const stored = this.storage.read();

    if (stored.kind !== 'AVAILABLE') {
      return unconfirmed();
    }

    const previous = this.#attempt;

    // A retry of an existing target must retain its exact
    // identity and original context snapshot.
    if (
      previous !== null &&
      previous.identity.sessionId === identity.sessionId &&
      !sameIdentity(previous.identity, identity)
    ) {
      return Object.freeze({
        kind: 'SUPERSEDED',
      });
    }

    const verified = this.#verified;

    if (
      verified !== null &&
      sameIdentity(verified.attempt.identity, identity) &&
      JSON.stringify(stored.metadata) === JSON.stringify(verified.candidate)
    ) {
      // Previous authoritative response is already verified,
      // and the exact final snapshot is now confirmed.
      // No further backend request is necessary.
      return verified.receipt;
    }

    const original = assertRevocationReconciliationEligible(stored.metadata, this.now());

    if (
      previous !== null &&
      sameIdentity(previous.identity, identity) &&
      JSON.stringify(previous.original) !== JSON.stringify(original)
    ) {
      return unconfirmed();
    }

    // An explicit retry may reuse restricted mode only for the
    // exact previously captured reconciliation attempt.
    // Never retain the signed credential in durable metadata.
    const restricted =
      expiredEvidence !== undefined ||
      (
        automaticCurrent === undefined &&
        previous !== null &&
        previous.restricted &&
        sameIdentity(previous.identity, identity)
      );

    const signedEvidence = restricted
      ? state.getAccessTokenForLogout?.() ?? null
      : state.getAccessToken();

    if (
      restricted &&
      (
        state.getAccessToken() !== null ||
        original.refresh === null ||
        typeof this.api.reconcileExpiredRevokedSession !== 'function' ||
        (
          expiredEvidence !== undefined &&
          signedEvidence !== expiredEvidence
        )
      )
    ) {
      return Object.freeze({ kind: 'NOT_ELIGIBLE' });
    }

    if (
      signedEvidence === null ||
      typeof signedEvidence !== 'string' ||
      signedEvidence.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/.test(signedEvidence)
    ) {
      return Object.freeze({
        kind: 'NOT_ELIGIBLE',
      });
    }

    const attempt: ReconciliationAttempt = Object.freeze({
      identity,
      original,
      restricted,
    });

    const owner = this.restriction.claim({
      kind: 'RECONCILIATION',
      generation: identity.generation,
      lifecycleId: identity.lifecycleId,
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextSlot: original.context.slot,
      originalRevision: original.context.revision,
      requestId: null,
    });

    if (owner === null) {
      return unconfirmed();
    }

    this.#restrictionOwner = owner;

    this.#attempt = attempt;

    // A newly explicit target cannot reuse old receipts.
    if (verified !== null && !sameIdentity(verified.attempt.identity, identity)) {
      this.#verified = null;
    }

    const evidenceCurrent = () =>
      restricted
        ? state.getAccessToken() === null &&
          state.getAccessTokenForLogout?.() === signedEvidence
        : state.getAccessToken() === signedEvidence;

    const current = () =>
      automaticCurrent === undefined
        ? !restricted || evidenceCurrent()
        : automaticCurrent() &&
          this.restriction.ownsAutomaticReconciliation(owner) &&
          evidenceCurrent();

    this.requireCurrent(state, attempt);
    if (!current()) return unconfirmed();

    const context = {
      contextSlot: original.context.slot,
      contextRevision: original.context.revision,
    };

    const request = restricted
      ? this.api.reconcileExpiredRevokedSession!(
          context,
          original.refresh!.slot,
          signedEvidence,
        )
      : this.api.reconcileRevokedSession(
          context,
          signedEvidence,
        );
    const response = await firstValueFrom(
      automaticCurrent === undefined ? request : request.pipe(timeout({ first: 5000 })),
    );

    this.requireCurrent(state, attempt);
    if (!current()) return unconfirmed();

    const candidate = acceptReconciledRevocationMetadata(original, response);

    const receipt: RevocationReconciliationReceipt = Object.freeze({
      kind: 'REVOCATION_RECONCILED',
      sessionId: identity.sessionId,
      originalRevision: original.context.revision,
      contextRevision: candidate.context.revision,
    });

    this.#verified = Object.freeze({
      attempt,
      candidate,
      receipt,
    });

    if (this.storage.reconcileRevokedSession(original, response) !== 'SAVED') {
      return unconfirmed();
    }

    if (!sameState(state, identity) || !current()) {
      return Object.freeze({
        kind: 'SUPERSEDED',
      });
    }

    const final = this.storage.read();

    if (
      final.kind !== 'AVAILABLE' ||
      JSON.stringify(final.metadata) !== JSON.stringify(candidate)
    ) {
      return unconfirmed();
    }

    return receipt;
  }

  /**
   * Finalize only the locally retained authoritative
   * reconciliation receipt and exact original session.
   */
  finalizeReconciled(
    state: LocalRevocationFinalizationState,
    expectedSessionId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LocalRevocationFinalizationOutcome>> {
    return this.lock.run(async () =>
      this.finalizeLocked(state, expectedSessionId, expectedOriginalRevision),
    );
  }

  private finalizeLocked(
    state: LocalRevocationFinalizationState,
    expectedSessionId: string,
    expectedOriginalRevision: string,
  ): LocalRevocationFinalizationOutcome {
    const verified = this.#verified;

    if (
      verified === null ||
      verified.receipt.sessionId !== expectedSessionId ||
      verified.receipt.originalRevision !== expectedOriginalRevision
    ) {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    const finalized = this.#localFinalizer.finalizeLocked(
      state,
      this.storage,
      verified.attempt.identity,
      verified.candidate,
      verified,
    );

    if (finalized.kind === 'LOGGED_OUT' && this.#restrictionOwner !== null) {
      this.restriction.releaseFinalized(this.#restrictionOwner);
    }

    return finalized;
  }

  private requireCurrent(
    state: RevocationReconciliationState,
    attempt: ReconciliationAttempt,
  ): void {
    const stored = this.storage.read();
    const now = this.now();

    if (
      !sameState(state, attempt.identity) ||
      stored.kind !== 'AVAILABLE' ||
      JSON.stringify(stored.metadata) !== JSON.stringify(attempt.original) ||
      !Number.isFinite(now) ||
      now >= Date.parse(attempt.original.context.expiresAt)
    ) {
      throw new Error('Revocation reconciliation is unconfirmed.');
    }
  }
}

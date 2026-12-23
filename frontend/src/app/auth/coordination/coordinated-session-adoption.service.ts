import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { AuthStateService } from '../state/auth-state.service';
import { AuthApiService } from '../services/auth-api.service';
import { AuthRecoveryService } from '../services/auth-recovery.service';
import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import {
  parseAccessCredentialsResponse,
  parseCoordinatedSessionResponse,
  parseOwnAccountResponse,
} from '../models/auth-response.validation';

import type {
  FinalizedSessionEvidence,
  LockHeldSessionAdoption,
} from './browser-session-execution';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

export interface RefreshExecutionIdentity {
  readonly userId: string;
  readonly sessionId: string;
  readonly signedEvidence: string;
}

/**
 * Internal recovery authorization.
 * This evidence is not sufficient without exact recovery
 * ownership, current browser state and server validation.
 */
export interface RecoveryAdoptionIdentity {
  readonly operationId: string;
  readonly originalRevision: string;
  readonly userId: string;
  readonly sessionId: string;
}

export interface SessionAdoptionTarget {
  readonly generation: number;
  readonly lifecycleId: number | null;
  readonly mode: 'ESTABLISH' | 'REFRESH';
}

/**
 * Internal application-state adoption boundary.
 * Must be invoked within the shared browser lock.
 * No credential persistence or automatic retries.
 */
@Injectable({ providedIn: 'root' })
export class CoordinatedSessionAdoptionService {
  readonly #state = inject(AuthStateService);
  readonly #api = inject(AuthApiService);
  readonly #recovery = inject(AuthRecoveryService);
  readonly #restriction = inject(
    SessionValidationRestrictionService,
  );

  createAdoption(
    target: SessionAdoptionTarget,
  ): LockHeldSessionAdoption {
    const expected = Object.freeze({
      generation: target.generation,
      lifecycleId: target.lifecycleId,
      mode: target.mode,
    });

    let used = false;

    return async (evidence, isCurrent, onAdopted) => {
      if (used) {
        return false;
      }

      used = true;

      return this.adopt(
        expected, evidence, isCurrent, onAdopted,
      );
    };
  }

  /**
   * Read-only authorization before coordinated execution.
   * Final adoption independently repeats this policy.
   */
  canExecute(
    target: SessionAdoptionTarget,
    isCurrent: () => boolean,
  ): boolean {
    try {
      return this.eligible(target, isCurrent);
    } catch {
      return false;
    }
  }

  /**
   * Authorize refresh against the exact current in-memory
   * account, server session and signed refresh evidence.
   *
   * Read-only. No credential persistence or network access.
   */
  canExecuteRefresh(
    target: SessionAdoptionTarget,
    isCurrent: () => boolean,
    identity: RefreshExecutionIdentity,
  ): boolean {
    try {
      if (
        target.mode !== 'REFRESH' ||
        !this.eligible(target, isCurrent)
      ) {
        return false;
      }

      const userId = identity.userId;
      const sessionId = identity.sessionId;
      const signedEvidence = identity.signedEvidence;

      return (
        typeof userId === 'string' &&
        userId.length > 0 &&
        typeof sessionId === 'string' &&
        sessionId.length > 0 &&
        typeof signedEvidence === 'string' &&
        signedEvidence.length > 0 &&
        signedEvidence.length <= 4096 &&
        this.#state.account()?.id === userId &&
        this.#state.getServerSessionId() === sessionId &&
        this.#state.getAccessTokenForRefresh() === signedEvidence &&
        this.eligible(target, isCurrent)
      );
    } catch {
      return false;
    }
  }

  /**
   * Recovery-specific read-only state validation.
   * Does not bypass or release the ordinary recovery guard.
   */
  canExecuteRecovery(
    target: SessionAdoptionTarget,
    identity: RecoveryAdoptionIdentity,
    isCurrent: () => boolean,
  ): boolean {
    try {
      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

      const validId = (value: unknown): boolean =>
        typeof value === 'string' &&
        value.length === 36 &&
        uuid.test(value);

      if (
        !validId(identity.operationId) ||
        !validId(identity.userId) ||
        !validId(identity.sessionId) ||
        typeof identity.originalRevision !== 'string' ||
        identity.originalRevision.length > 19 ||
        !/^[1-9][0-9]*$/.test(identity.originalRevision)
      ) {
        return false;
      }

      const revision = BigInt(identity.originalRevision);

      return (
        revision.toString() === identity.originalRevision &&
        revision < 9223372036854775807n &&
        target.mode === 'ESTABLISH' &&
        target.lifecycleId === null &&
        Number.isSafeInteger(target.generation) &&
        target.generation >= 0 &&
        isCurrent() === true &&
        this.#state.isCurrentGeneration(target.generation) &&
        this.#state.getSessionLifecycleId() === null &&
        this.#state.status() === 'ANONYMOUS' &&
        this.#recovery.required() &&
        this.#recovery.authorizesCoordinatedRestoration(
          identity.operationId,
          identity.originalRevision,
          target.generation,
        ) &&
        !this.#restriction.isRestricted(null) &&
        !this.#restriction.hasUnresolvedReset(null) &&
        isCurrent() === true
      );
    } catch {
      return false;
    }
  }

  /**
   * Single-use adoption for an explicitly authorized
   * acknowledged email-login restoration.
   *
   * Recovery ownership remains restricted until the
   * outer execution result is independently confirmed.
   */
  createRecoveryAdoption(
    target: SessionAdoptionTarget,
    identity: RecoveryAdoptionIdentity,
  ): LockHeldSessionAdoption {
    const expected = Object.freeze({
      generation: target.generation,
      lifecycleId: target.lifecycleId,
      mode: target.mode,
    });

    const predecessor = Object.freeze({
      operationId: identity.operationId,
      originalRevision: identity.originalRevision,
      userId: identity.userId,
      sessionId: identity.sessionId,
    });

    let used = false;

    return async (evidence, isCurrent, onAdopted) => {
      if (used) {
        return false;
      }

      used = true;

      return this.adopt(
        expected,
        evidence,
        isCurrent,
        onAdopted,
        predecessor,
      );
    };
  }

  private eligible(
    target: SessionAdoptionTarget,
    isCurrent: () => boolean,
  ): boolean {
    if (
      !isCurrent() ||
      !this.#state.isCurrentGeneration(target.generation) ||
      this.#state.getSessionLifecycleId() !== target.lifecycleId ||
      this.#recovery.required() ||
      this.#restriction.isRestricted(target.lifecycleId) ||
      this.#restriction.hasUnresolvedReset(target.lifecycleId)
    ) {
      return false;
    }

    const status = this.#state.status();

    if (target.mode === 'REFRESH') {
      return (
        target.lifecycleId !== null &&
        status === 'AUTHENTICATED'
      );
    }

    return (
      target.mode === 'ESTABLISH' &&
      target.lifecycleId === null &&
      (status === 'ANONYMOUS' || status === 'RESTORING')
    );
  }

  private async adopt(
    target: SessionAdoptionTarget,
    evidence: FinalizedSessionEvidence,
    isCurrent: () => boolean,
    onAdopted?: () => void,
    recoveryIdentity?: RecoveryAdoptionIdentity,
  ): Promise<boolean> {
    try {
      const eligible = (): boolean =>
        recoveryIdentity === undefined
          ? this.eligible(target, isCurrent)
          : this.canExecuteRecovery(
              target, recoveryIdentity, isCurrent,
            );

      if (
        !eligible() ||
        evidence.kind !== 'SESSION_FINALIZED'
      ) {
        return false;
      }

      const session = parseCoordinatedSessionResponse(
        evidence.session,
      );

      if (recoveryIdentity !== undefined) {
        const expectedRevision =
          BigInt(recoveryIdentity.originalRevision) + 2n;

        if (
          expectedRevision > 9223372036854775807n ||
          session.userId !== recoveryIdentity.userId ||
          session.sessionId !== recoveryIdentity.sessionId ||
          session.contextRevision !== expectedRevision.toString() ||
          session.refreshGeneration !== '1'
        ) {
          return false;
        }
      }

      const metadata = parseBrowserCoordinationMetadata(
        evidence.metadata,
      );

      if (
        metadata.operation !== null ||
        metadata.preparation != null ||
        metadata.refresh === null ||
        metadata.context.revision !== session.contextRevision ||
        metadata.context.expiresAt !== session.sessionExpiresAt ||
        metadata.refresh.slot !== session.refreshCookieSlot ||
        metadata.refresh.generation !== session.refreshGeneration ||
        metadata.refresh.expiresAt !== session.sessionExpiresAt
      ) {
        return false;
      }

      const credentials = parseAccessCredentialsResponse({
        accessToken: session.accessToken,
        tokenType: session.tokenType,
        expiresIn: session.expiresIn,
        userId: session.userId,
      });

      const receivedAt = evidence.receivedAt;

      const currentLifetime = (): boolean => {
        const now = Date.now();
        const expiry = receivedAt + credentials.expiresIn * 1000;

        return (
          Number.isSafeInteger(receivedAt) &&
          receivedAt > 0 &&
          Date.parse(session.sessionCreatedAt) <= receivedAt &&
          receivedAt <= now &&
          Number.isSafeInteger(expiry) &&
          now < expiry &&
          now < Date.parse(session.sessionExpiresAt)
        );
      };

      if (
        credentials.accessToken.length > 4096 ||
        !currentLifetime()
      ) {
        return false;
      }

      if (
        target.mode === 'REFRESH' &&
        (
          this.#state.account()?.id !== credentials.userId ||
          this.#state.getServerSessionId() !== session.sessionId
        )
      ) {
        return false;
      }

      const account = parseOwnAccountResponse(
        await firstValueFrom(
          this.#api.me(credentials.accessToken),
        ),
      );

      if (
        account.id !== credentials.userId ||
        !currentLifetime() ||
        !eligible()
      ) {
        return false;
      }

      // No asynchronous boundary between final validation
      // and the synchronous authentication-state transition.
      if (target.mode === 'REFRESH') {
        if (
          this.#state.account()?.id !== account.id ||
          this.#state.getServerSessionId() !== session.sessionId
        ) {
          return false;
        }

        const adopted = this.#state.replaceCredentials(
          target.generation,
          credentials,
          receivedAt,
          session.sessionId,
        );

        if (adopted) {
          onAdopted?.();
        }

        return adopted;
      }

      const adopted = this.#state.establishSession(
        target.generation,
        credentials,
        account,
        receivedAt,
        session.sessionId,
      );

      if (adopted) {
        onAdopted?.();
      }

      return adopted;
    } catch {
      return false;
    }
  }
}

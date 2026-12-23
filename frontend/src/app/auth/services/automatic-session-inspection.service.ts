import { Injectable, Injector, inject } from '@angular/core';
import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';
import { firstValueFrom, timeout } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthRuntimeService } from '../coordination/browser-auth-runtime.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { BrowserCoordinationMetadata } from '../coordination/browser-coordination-metadata.policy';

import { AuthStateService } from '../state/auth-state.service';

import { AuthSessionService } from './auth-session.service';
import { AuthRecoveryService } from './auth-recovery.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import { CoordinatedAuthApiService } from './coordinated-auth-api.service';

export type AutomaticSessionInspectionResult =
  'PRESERVED' | 'REVOKED' | 'NOT_ELIGIBLE' | 'BUSY' | 'UNCONFIRMED' | 'SUPERSEDED';

function cleanMetadata(metadata: BrowserCoordinationMetadata): boolean {
  const now = Date.now();

  const contextExpiry = Date.parse(metadata.context.expiresAt);

  if (
    !Number.isFinite(contextExpiry) ||
    contextExpiry <= now ||
    metadata.context.revision === '0' ||
    metadata.operation !== null ||
    metadata.preparation != null
  ) {
    return false;
  }

  if (metadata.refresh !== null) {
    const refreshExpiry = Date.parse(metadata.refresh.expiresAt);

    if (!Number.isFinite(refreshExpiry) || refreshExpiry <= now) {
      return false;
    }
  }

  return true;
}

/**
 * Exact, read-only inspection of a stale authenticated tab.
 *
 * Inspection is read-only. Only exact authoritative revoked proof
 * permits the existing reconciliation workflow to release revoked
 * authority and finalize its own browser metadata. No restore,
 * refresh, rotation, operation replay or active revocation.
 */
@Injectable({ providedIn: 'root' })
export class AutomaticSessionInspectionService {
  readonly #enabled = inject(PRODUCTION_COORDINATED_AUTH);
  readonly #injector = inject(Injector);

  readonly #runtime = inject(BrowserAuthRuntimeService);
  readonly #state = inject(AuthStateService);
  readonly #session = inject(AuthSessionService);
  readonly #recovery = inject(AuthRecoveryService);
  readonly #revocation = inject(BrowserRevocationRestriction);
  readonly #startup = inject(CoordinatedAuthStartupService);
  readonly #api = inject(CoordinatedAuthApiService);

  readonly #validation = inject(SessionValidationRestrictionService);

  async inspect(
    expectedRevision: bigint,
    scheduled = false,
  ): Promise<AutomaticSessionInspectionResult> {
    try {
      if (!this.#enabled || !this.#runtime.isCurrent(expectedRevision)) {
        return 'NOT_ELIGIBLE';
      }

      const eligible = () =>
        this.#revocation.canInspectInvalidatedStartup() ||
        (scheduled && this.#revocation.canInspectCurrentStartup());

      if (
        this.#state.status() !== 'AUTHENTICATED' ||
        !eligible() ||
        this.#recovery.hasIndependentRecoveryRestriction()
      ) {
        return 'NOT_ELIGIBLE';
      }

      const generation = this.#state.getGeneration();
      const lifecycleId = this.#state.getSessionLifecycleId();
      const userId = this.#state.account()?.id;
      const sessionId = this.#state.getServerSessionId();

      // Expired evidence is permitted exclusively for the restricted
      // revoked-session inspection and reconciliation endpoints.
      const ordinaryEvidence = this.#state.getAccessToken();
      const expired = ordinaryEvidence === null;
      const evidence = ordinaryEvidence ??
        this.#state.getAccessTokenForLogout();

      if (
        lifecycleId === null ||
        typeof userId !== 'string' ||
        sessionId === null ||
        evidence === null ||
        this.#validation.isRestricted(lifecycleId) ||
        this.#session.hasInterruptedRefreshBarrier()
      ) {
        return 'NOT_ELIGIBLE';
      }

      const runtime = this.#runtime.initialize();

      if (runtime.kind !== 'AVAILABLE') {
        return 'UNCONFIRMED';
      }

      const identityCurrent = (): boolean =>
        this.#runtime.isCurrent(expectedRevision) &&
        this.#state.status() === 'AUTHENTICATED' &&
        this.#state.isCurrentGeneration(generation) &&
        this.#state.getSessionLifecycleId() === lifecycleId &&
        this.#state.account()?.id === userId &&
        this.#state.getServerSessionId() === sessionId &&
        (expired
          ? this.#state.getAccessToken() === null &&
            this.#state.getAccessTokenForLogout() === evidence
          : this.#state.getAccessToken() === evidence) &&
        !this.#recovery.hasIndependentRecoveryRestriction() &&
        !this.#validation.isRestricted(lifecycleId) &&
        !this.#session.hasInterruptedRefreshBarrier();

      const current = () => identityCurrent() && eligible();
      let reconciled = false;
      const confirm = (readiness: 'CONTEXT_AVAILABLE' | 'RESTORATION_REQUIRED') =>
        scheduled
          ? this.#startup.confirmAuthoritativeReinspection(expectedRevision, readiness, true)
          : this.#startup.confirmAuthoritativeReinspection(expectedRevision, readiness);

      const exclusive = await this.#session.runExclusiveSessionOperation(
        async (): Promise<AutomaticSessionInspectionResult> => {
          const locked = await runtime.runtime.lock.run(
            async (): Promise<AutomaticSessionInspectionResult> => {
              if (!current()) {
                return 'SUPERSEDED';
              }

              const initial = runtime.runtime.storage.read();

              if (initial.kind !== 'AVAILABLE' || !cleanMetadata(initial.metadata)) {
                return 'UNCONFIRMED';
              }

              const metadata = initial.metadata;
              const snapshot = JSON.stringify(metadata);

              if (expired && metadata.refresh === null) {
                return 'NOT_ELIGIBLE';
              }

              const context = {
                contextSlot: metadata.context.slot,
                contextRevision: metadata.context.revision,
              };

              const request = expired
                ? this.#api.inspectExpiredSession(
                    context,
                    metadata.refresh!.slot,
                    evidence,
                    userId,
                    sessionId,
                  )
                : this.#api.inspectSession(
                    context,
                    evidence,
                    userId,
                    sessionId,
                  );

              let proof;

              try {
                proof = await firstValueFrom(
                  request.pipe(timeout({ first: 5000 })),
                );
              } catch (error) {
                // No restricted revoked-only proof is not authorization
                // to change a healthy or otherwise unconfirmed session.
                if (
                  expired &&
                  error instanceof HttpErrorResponse &&
                  error.status === 401
                ) {
                  return current() ? 'NOT_ELIGIBLE' : 'SUPERSEDED';
                }

                throw error;
              }

              if (!current()) {
                return 'SUPERSEDED';
              }

              const latest = runtime.runtime.storage.read();

              if (
                latest.kind !== 'AVAILABLE' ||
                !cleanMetadata(latest.metadata) ||
                JSON.stringify(latest.metadata) !== snapshot
              ) {
                return 'SUPERSEDED';
              }

              // Independently retain exact response binding.
              if (
                proof.userId !== userId ||
                proof.sessionId !== sessionId ||
                proof.contextRevision !== metadata.context.revision
              ) {
                return 'UNCONFIRMED';
              }

              if (
                expired &&
                proof.status !== 'REVOKED_RECONCILIATION_REQUIRED'
              ) {
                return 'UNCONFIRMED';
              }

              if (proof.status === 'ACTIVE') {
                if (metadata.refresh === null || !current() || !confirm('RESTORATION_REQUIRED')) {
                  return 'UNCONFIRMED';
                }

                return 'PRESERVED';
              }

              if (proof.status === 'REVOKED_RECONCILIATION_REQUIRED') {
                if (metadata.refresh === null || !current()) return 'UNCONFIRMED';
                const coordinator = this.#injector
                  .get(BrowserAuthCoordinationService);

                const final = expired
                  ? await coordinator.reconcileInspectedRevokedSessionLocked(
                      this.#state,
                      sessionId,
                      metadata,
                      current,
                      identityCurrent,
                      evidence,
                    )
                  : await coordinator.reconcileInspectedRevokedSessionLocked(
                      this.#state,
                      sessionId,
                      metadata,
                      current,
                      identityCurrent,
                    );
                if (
                  final.kind !== 'LOGGED_OUT' ||
                  final.sessionId !== sessionId ||
                  this.#state.status() !== 'ANONYMOUS' ||
                  this.#state.getGeneration() !== generation + 1 ||
                  this.#state.getSessionLifecycleId() !== null ||
                  this.#state.getServerSessionId() !== null ||
                  this.#state.getAccessTokenForLogout() !== null
                ) {
                  return 'UNCONFIRMED';
                }
                reconciled = true;
                return 'REVOKED';
              }

              if (proof.status === 'REVOKED') {
                // A different retained refresh reference
                // could represent a newer session.
                // Do not automatically adopt or modify it.
                if (metadata.refresh !== null || !current() || !confirm('CONTEXT_AVAILABLE')) {
                  return 'UNCONFIRMED';
                }

                return this.#state.finishAsAnonymous(generation) ? 'REVOKED' : 'SUPERSEDED';
              }

              return 'UNCONFIRMED';
            },
          );

          switch (locked.kind) {
            case 'COMPLETED':
              if (reconciled) {
                // Fresh startup inspection after releasing the browser lock.
                // The local exclusive operation is still held.
                if (
                  this.#state.status() !== 'ANONYMOUS' ||
                  this.#state.getGeneration() !== generation + 1 ||
                  this.#recovery.hasIndependentRecoveryRestriction()
                ) {
                  return 'SUPERSEDED';
                }
                const readiness = await this.#startup.reinspect();
                if (
                  this.#state.status() !== 'ANONYMOUS' ||
                  this.#state.getGeneration() !== generation + 1
                ) {
                  return 'SUPERSEDED';
                }
                if (readiness !== 'CONTEXT_AVAILABLE') return 'UNCONFIRMED';
              }
              return locked.value;

            case 'BUSY':
              return 'BUSY';

            default:
              return 'UNCONFIRMED';
          }
        },
      );

      return exclusive.kind === 'COMPLETED' ? exclusive.value : 'BUSY';
    } catch {
      return 'UNCONFIRMED';
    }
  }
}

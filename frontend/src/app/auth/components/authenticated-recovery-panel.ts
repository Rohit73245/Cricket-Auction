import { Component, computed, inject, signal } from '@angular/core';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { AuthRecoveryService } from '../services/auth-recovery.service';
import { AuthStateService } from '../state/auth-state.service';
import { ProductionRestrictedSessionRecoveryService } from '../services/production-restricted-session-recovery.service';

@Component({
  selector: 'app-authenticated-recovery-panel',
  standalone: true,
  template: `
    @if (visible()) {
      <section class="recovery-panel" aria-label="Authentication recovery">
        <p role="status">
          Authentication recovery is required before continuing authentication operations.
        </p>

        @if (recoveryRequired()) {
          <button type="button" [disabled]="busy()" (click)="retry()">
            {{ busy() ? 'Checking recovery…' : 'Retry authentication recovery' }}
          </button>
        }

        @if (validationRequired()) {
          <p>Current session validation is restricted.</p>

          <button type="button" [disabled]="busy()" (click)="retryValidation()">
            Retry session validation
          </button>

          <button type="button" [disabled]="busy()" (click)="reconcileRevokedSession()">
            Reconcile revoked session
          </button>

          <p>Revoked-session reconciliation requires an exact server-confirmed revocation.</p>
        }

        @if (message()) {
          <p role="status">{{ message() }}</p>
        }
      </section>
    }
  `,
  styles: [
    `
      .recovery-panel {
        max-width: 72rem;
        margin: 0.75rem auto;
        padding: 1rem;
        border: 1px solid currentColor;
        border-radius: 0.5rem;
      }

      button {
        font: inherit;
        cursor: pointer;
        padding: 0.5rem 1rem;
      }

      button:disabled {
        cursor: default;
      }

      p {
        margin: 0 0 0.75rem;
      }
    `,
  ],
})
export class AuthenticatedRecoveryPanel {
  private readonly enabled = inject(PRODUCTION_COORDINATED_AUTH);
  private readonly state = inject(AuthStateService);
  private readonly recovery = inject(AuthRecoveryService);
  private readonly restrictedSession = inject(ProductionRestrictedSessionRecoveryService);

  private readonly running = signal(false);

  readonly message = signal('');

  readonly recoveryRequired = computed(
    () =>
      this.enabled &&
      this.state.status() === 'AUTHENTICATED' &&
      this.recovery.recoveryActionRequired(),
  );

  readonly validationRequired = computed(
    () =>
      this.enabled && this.state.status() === 'AUTHENTICATED' && this.restrictedSession.required(),
  );

  readonly visible = computed(() => this.recoveryRequired() || this.validationRequired());

  readonly busy = computed(
    () => this.running() || this.recovery.retrying() || this.restrictedSession.running(),
  );

  async retry(): Promise<void> {
    if (!this.recoveryRequired() || this.busy()) {
      return;
    }

    this.running.set(true);
    this.message.set('');

    try {
      const result = await this.recovery.retryRecovery();

      if (!this.visible()) {
        return;
      }

      switch (result) {
        case 'BUSY':
          this.message.set('Another authentication operation is in progress.');
          break;

        case 'STATE_CHANGED':
          this.message.set('Authentication state changed. Please check again.');
          break;

        default:
          this.message.set(
            'Recovery remains unconfirmed. Your session has not been cleared by this panel.',
          );
      }
    } catch {
      if (this.visible()) {
        this.message.set('Recovery could not be confirmed. Please try again.');
      }
    } finally {
      this.running.set(false);
    }
  }

  async retryValidation(): Promise<void> {
    await this.runRestrictedAction(false);
  }

  async reconcileRevokedSession(): Promise<void> {
    await this.runRestrictedAction(true);
  }

  private async runRestrictedAction(reconcile: boolean): Promise<void> {
    if (!this.validationRequired() || this.busy()) {
      return;
    }

    this.running.set(true);
    this.message.set('');

    try {
      const result = reconcile
        ? await this.restrictedSession.reconcileRevokedSession()
        : await this.restrictedSession.retryValidation();

      if (this.visible()) {
        this.message.set(
          result === 'BUSY'
            ? 'Another authentication operation is in progress.'
            : 'Session recovery remains unconfirmed.',
        );
      }
    } catch {
      if (this.visible()) {
        this.message.set('Session recovery could not be confirmed.');
      }
    } finally {
      this.running.set(false);
    }
  }
}

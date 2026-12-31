import {
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';

import { RouterLink } from '@angular/router';
import { defer, take, throwIfEmpty } from 'rxjs';

import {
  AuthStateService,
} from '../../auth/state/auth-state.service';

import {
  AuthSessionService,
} from '../../auth/services/auth-session.service';

import {
  SessionValidationRestrictionService,
} from '../../auth/services/session-validation-restriction.service';

import {
  FreshSquadApiService,
  FreshSquadDraftSummary,
  FreshSquadDraftStage,
} from '../../services/fresh-squad-api';

interface DraftListState {
  readonly lifecycle: number | null;
  readonly loading: boolean;
  readonly error: string;
  readonly drafts: readonly FreshSquadDraftSummary[];
}

@Component({
  selector: 'app-fresh-squad-drafts',
  imports: [RouterLink],
  templateUrl: './fresh-squad-drafts.html',
  styles: [`
    :host {
      display: block;
      margin: 24px 0;
    }

    .draft-panel {
      padding: 20px;
      border: 1px solid rgba(128, 128, 128, .25);
      border-radius: 12px;
    }

    .draft-header, .draft-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }

    .draft-row {
      padding: 16px 0;
      border-top: 1px solid rgba(128, 128, 128, .2);
    }

    .draft-name {
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .draft-meta {
      font-size: .85rem;
      opacity: .8;
      margin-top: 5px;
    }

    .draft-action {
      color: inherit;
      text-decoration: underline;
      text-underline-offset: 3px;
    }

    .draft-refresh {
      cursor: pointer;
      padding: 8px 14px;
      border: 1px solid currentColor;
      border-radius: 6px;
      background: transparent;
      color: inherit;
    }

    .draft-refresh:disabled {
      cursor: default;
      opacity: .5;
    }
  `],
})
export class FreshSquadDrafts {
  private readonly api = inject(FreshSquadApiService);
  private readonly auth = inject(AuthStateService);
  private readonly session = inject(AuthSessionService);

  private readonly restriction =
    inject(SessionValidationRestrictionService);

  private readonly revision = signal(0);

  private readonly result = signal<DraftListState>({
    lifecycle: null,
    loading: false,
    error: '',
    drafts: [],
  });

  private currentLifecycle(): number | null {
    this.auth.state();

    const lifecycle = this.auth.getSessionLifecycleId();

    if (
      this.auth.status() !== 'AUTHENTICATED' ||
      !this.auth.isEmailVerified() ||
      lifecycle === null ||
      this.session.isExclusiveOperationPending() ||
      this.restriction.isRestricted(lifecycle)
    ) {
      return null;
    }

    return lifecycle;
  }

  readonly lifecycle = computed(
    () => this.currentLifecycle(),
  );

  readonly available = computed(
    () => this.lifecycle() !== null,
  );

  readonly drafts = computed(() => {
    const current = this.lifecycle();
    const result = this.result();

    return current !== null &&
      current === result.lifecycle
      ? result.drafts
      : [];
  });

  readonly loading = computed(() => {
    const current = this.lifecycle();
    const result = this.result();

    return current !== null &&
      current === result.lifecycle &&
      result.loading;
  });

  readonly error = computed(() => {
    const current = this.lifecycle();
    const result = this.result();

    return current !== null &&
      current === result.lifecycle
      ? result.error
      : '';
  });

  private readonly loadEffect = effect(onCleanup => {
    const lifecycle = this.lifecycle();
    const revision = this.revision();

    let active = true;

    const current = () =>
      active &&
      this.currentLifecycle() === lifecycle &&
      this.revision() === revision;

    this.result.set({
      lifecycle,
      loading: lifecycle !== null,
      error: '',
      drafts: [],
    });

    if (lifecycle === null) return;

    const subscription = untracked(() =>
      defer(() => this.api.listDrafts()).pipe(
        take(1),
        throwIfEmpty(),
      ).subscribe({
        next: drafts => {
          if (!current()) return;

          this.result.set({
            lifecycle,
            loading: false,
            error: '',
            drafts,
          });
        },
        error: () => {
          if (!current()) return;

          this.result.set({
            lifecycle,
            loading: false,
            error: 'Unable to load Fresh Squad drafts.',
            drafts: [],
          });
        },
      }),
    );

    onCleanup(() => {
      active = false;
      subscription.unsubscribe();
    });
  });

  refresh(): void {
    if (this.currentLifecycle() === null) return;

    this.result.set({
      lifecycle: this.currentLifecycle(),
      loading: true,
      error: '',
      drafts: [],
    });

    this.revision.update(value => value + 1);
  }

  stageLabel(stage: FreshSquadDraftStage): string {
    switch (stage) {
      case 'CONFIGURATION':
        return 'Configuration';
      case 'INITIALIZED':
        return 'Initialized';
      case 'FINALIZED':
        return 'Queue finalized';
    }
  }

  actionLabel(stage: FreshSquadDraftStage): string {
    switch (stage) {
      case 'CONFIGURATION':
        return 'Continue setup';
      case 'INITIALIZED':
        return 'Continue queue setup';
      case 'FINALIZED':
        return 'View draft';
    }
  }
}

import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Subject,
  catchError,
  defer,
  distinctUntilChanged,
  map,
  of,
  switchMap,
  takeUntil,
} from 'rxjs';
import type { FreshSquadQueueMode } from '../../services/fresh-squad-api';
import { CustomRetentionApiService } from '../../services/custom-retention-api';
import type {
  CustomRetentionBidIncrements,
  CustomRetentionBidTier,
  CustomRetentionDecisionConfigReadResult,
  CustomRetentionDraftResult,
  CustomRetentionInitializedState,
  CustomRetentionTeamDecisionReadResult,
} from '../../services/custom-retention-response';

@Component({
  selector: 'app-custom-retention-setup',
  imports: [RouterLink, FormsModule],
  templateUrl: './custom-retention-setup.html',
  styleUrl: '../league-selection/league-selection.css',
})
export class CustomRetentionSetup implements OnInit {
  private readonly api = inject(CustomRetentionApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly routeChanged = new Subject<void>();

  readonly auctionId = signal('');
  readonly draft = signal<CustomRetentionDraftResult | null>(null);
  readonly initializedState = signal<CustomRetentionInitializedState | null>(null);
  readonly configState = signal<CustomRetentionDecisionConfigReadResult | null>(null);
  readonly teamDecision = signal<CustomRetentionTeamDecisionReadResult | null>(null);

  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly statusMessage = signal('');
  readonly actionError = signal('');
  readonly finalized = signal(false);

  // Host-configured retention & live rules (no overseas restriction).
  readonly minimumSquadSize = signal(11);
  readonly maximumSquadSize = signal(25);
  readonly maximumRetentionSlots = signal(6);
  readonly minimumRetentionPrice = signal('1000000.00');
  readonly rtmEnabled = signal(true);
  readonly queueMode = signal<FreshSquadQueueMode>('SET_WISE');
  readonly removedTeamCodes = signal<readonly string[]>([]);

  readonly incrementMode = signal<'FIXED' | 'TIERED'>('FIXED');
  readonly fixedIncrement = signal('500000.00');
  readonly bidTiers = signal<readonly CustomRetentionBidTier[]>([
    { below: '10000000.00', increment: '500000.00' },
  ]);
  readonly aboveLastTierIncrement = signal('2000000.00');

  // Ownership invitation inputs.
  readonly inviteTeamCode = signal('');
  readonly inviteRecipientId = signal('');
  readonly acceptInviteId = signal('');
  readonly revokeInviteId = signal('');

  // Team owner decision inputs.
  readonly decisionTeamCode = signal('');
  readonly draftSalaries = signal<Record<string, string>>({});

  readonly canSaveRetentionConfig = computed(() => {
    const d = this.draft();
    return (
      !this.busy() &&
      !this.finalized() &&
      d !== null &&
      this.configState()?.settings === null &&
      this.maximumSquadSize() >= 1 &&
      this.minimumSquadSize() >= 0 &&
      this.minimumSquadSize() <= this.maximumSquadSize() &&
      this.maximumRetentionSlots() >= 0 &&
      this.maximumRetentionSlots() <= this.maximumSquadSize()
    );
  });

  readonly canFinalize = computed(() => {
    const c = this.configState();
    if (this.busy() || this.finalized() || !c || !c.settings) return false;
    const removed = new Set(c.settings.removedTeamCodes);
    const activeTeams = c.teams.filter(t => !removed.has(t.teamCode));
    return activeTeams.length >= 2 && activeTeams.every(t => t.finalized);
  });

  isTeamRemoved(teamCode: string): boolean {
    return this.removedTeamCodes().includes(teamCode);
  }

  toggleRemovedTeam(teamCode: string): void {
    if (this.busy() || this.finalized()) return;
    this.removedTeamCodes.update(list =>
      list.includes(teamCode) ? list.filter(item => item !== teamCode) : [...list, teamCode],
    );
  }

  addTier(): void {
    this.bidTiers.update(tiers => [
      ...tiers,
      { below: '50000000.00', increment: '1000000.00' },
    ]);
  }

  removeTier(index: number): void {
    this.bidTiers.update(tiers => tiers.filter((_, i) => i !== index));
  }

  updateTier(index: number, field: 'below' | 'increment', value: string): void {
    this.bidTiers.update(tiers =>
      tiers.map((tier, i) => (i === index ? { ...tier, [field]: value } : tier)),
    );
  }

  buildBidIncrements(): CustomRetentionBidIncrements {
    if (this.incrementMode() === 'FIXED') {
      return {
        mode: 'FIXED',
        increment: this.fixedIncrement().trim(),
      };
    }

    return {
      mode: 'TIERED',
      tiers: this.bidTiers().map(t => ({
        below: t.below.trim(),
        increment: t.increment.trim(),
      })),
      aboveLastTier: {
        mode: 'FIXED',
        increment: this.aboveLastTierIncrement().trim(),
      },
    };
  }

  saveRetentionConfiguration(): void {
    const d = this.draft();
    if (!d || !this.canSaveRetentionConfig()) return;

    this.busy.set(true);
    this.actionError.set('');
    this.statusMessage.set('');

    defer(() =>
      this.api.saveRetentionConfiguration(d.auctionId, {
        draftRevision: d.revision,
        draftDigest: d.contentDigest,
        settings: {
          minimumSquadSize: Number(this.minimumSquadSize()),
          maximumSquadSize: Number(this.maximumSquadSize()),
          maximumRetentionSlots: Number(this.maximumRetentionSlots()),
          minimumRetentionPrice: this.minimumRetentionPrice().trim(),
          rtmEnabled: this.rtmEnabled(),
          queueMode: this.queueMode(),
          removedTeamCodes: [...this.removedTeamCodes()],
          bidIncrements: this.buildBidIncrements(),
        },
      }),
    )
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.statusMessage.set('Host retention and live bid-increment rules locked.');
          this.refreshConfigState(d.auctionId);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to save retention configuration.'));
        },
      });
  }

  refreshConfigState(id = this.auctionId()): void {
    if (!id) return;
    defer(() => this.api.readRetentionConfiguration(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: state => this.configState.set(state),
        error: () => this.configState.set(null),
      });
  }

  sendInvitation(): void {
    const d = this.draft();
    if (!d || this.busy()) return;
    const teamCode = this.inviteTeamCode().trim();
    const recipientId = this.inviteRecipientId().trim();
    if (!teamCode || !recipientId) return;

    this.busy.set(true);
    this.actionError.set('');
    this.statusMessage.set('');

    defer(() =>
      this.api.createInvitation(d.auctionId, {
        teamCode,
        recipientId,
        draftRevision: d.revision,
        draftDigest: d.contentDigest,
      }),
    )
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.inviteRecipientId.set('');
          this.statusMessage.set(`Invitation sent for ${teamCode}.`);
          this.refreshConfigState(d.auctionId);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to send invitation.'));
        },
      });
  }

  acceptInvitation(): void {
    const id = this.auctionId();
    const invitationId = this.acceptInviteId().trim();
    if (!id || !invitationId || this.busy()) return;

    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.acceptInvitation(id, invitationId))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.acceptInviteId.set('');
          this.statusMessage.set('Ownership invitation accepted.');
          this.refreshConfigState(id);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to accept invitation.'));
        },
      });
  }

  revokeInvitation(): void {
    const id = this.auctionId();
    const invitationId = this.revokeInviteId().trim();
    if (!id || !invitationId || this.busy()) return;

    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.revokeInvitation(id, invitationId))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.revokeInviteId.set('');
          this.statusMessage.set('Invitation revoked.');
          this.refreshConfigState(id);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to revoke invitation.'));
        },
      });
  }

  loadTeamDecision(): void {
    const id = this.auctionId();
    const teamCode = this.decisionTeamCode().trim();
    if (!id || !teamCode || this.busy()) return;

    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.readTeamDecision(id, teamCode))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          this.teamDecision.set(result);
          const salaries: Record<string, string> = {};
          for (const sel of result.selections) {
            salaries[sel.playerKey] = sel.retentionPrice;
          }
          this.draftSalaries.set(salaries);
          this.busy.set(false);
        },
        error: err => {
          this.busy.set(false);
          this.teamDecision.set(null);
          this.actionError.set(this.errorText(err, 'Unable to load team retention decision.'));
        },
      });
  }

  setPlayerSalary(playerKey: string, price: string): void {
    this.draftSalaries.update(current => ({ ...current, [playerKey]: price }));
  }

  submitTeamDecision(): void {
    const decision = this.teamDecision();
    if (!decision || decision.finalized || this.busy()) return;

    const selections = Object.entries(this.draftSalaries())
      .filter(([, price]) => price.trim().length > 0)
      .map(([playerKey, retentionPrice]) => ({
        playerKey,
        retentionPrice: retentionPrice.trim(),
      }));

    this.busy.set(true);
    this.actionError.set('');

    defer(() =>
      this.api.submitTeamDecision(decision.auctionId, {
        draftRevision: decision.draftRevision,
        draftDigest: decision.draftDigest,
        teamCode: decision.team.teamCode,
        selections,
      }),
    )
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.statusMessage.set(`Retention decision finalized for ${decision.team.teamCode}.`);
          this.loadTeamDecision();
          this.refreshConfigState(decision.auctionId);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to submit retention decision.'));
        },
      });
  }

  finalizeDraft(): void {
    const id = this.auctionId();
    if (!id || !this.canFinalize()) return;

    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.finalizeDraft(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          if (result.auctionId !== id || result.initialized !== true) {
            this.busy.set(false);
            this.actionError.set('Finalization response could not be verified.');
            return;
          }
          this.busy.set(false);
          this.draft.set(null);
          this.finalized.set(true);
          this.recoverInitializedState(id);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Finalization rejected.'));
        },
      });
  }

  recoverInitializedState(id = this.auctionId()): void {
    if (!id) return;
    defer(() => this.api.readInitialized(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: state => {
          this.initializedState.set(state);
          this.finalized.set(true);
          this.error.set('');
        },
        error: () => {
          // Fail closed without inventing missing rules or state.
        },
      });
  }

  finalizeQueue(): void {
    const id = this.auctionId();
    const state = this.initializedState();
    if (!id || !state || state.queueFinalized || this.busy()) return;

    this.busy.set(true);
    this.actionError.set('');
    this.statusMessage.set('');

    defer(() => this.api.finalizeQueue(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => {
          this.busy.set(false);
          this.initializedState.update(curr =>
            curr
              ? {
                  ...curr,
                  queueFinalized: true,
                  queueFinalizedAt: result.queueFinalizedAt,
                }
              : curr,
          );
          this.statusMessage.set(
            `Queue permanently finalized (${result.queuedPlayerCount} players).`,
          );
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Queue finalization rejected.'));
        },
      });
  }

  private reset(): void {
    this.routeChanged.next();
    this.draft.set(null);
    this.initializedState.set(null);
    this.configState.set(null);
    this.teamDecision.set(null);
    this.finalized.set(false);
    this.loading.set(true);
    this.busy.set(false);
    this.error.set('');
    this.statusMessage.set('');
    this.actionError.set('');
  }

  private errorText(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 401 || err.status === 403) {
        return 'You are not authorized for this Fully Customised retention action.';
      }
      if (err.status === 409) {
        return 'This draft is locked, finalized, or conflicts with the current revision.';
      }
    }
    return fallback;
  }

  ngOnInit(): void {
    this.route.paramMap
      .pipe(
        map(params => (params.get('id') ?? '').toLowerCase()),
        distinctUntilChanged(),
        switchMap(id => {
          this.reset();
          this.auctionId.set(id);
          return defer(() => this.api.readDraft(id)).pipe(
            map(result => ({ id, result, failure: null as unknown })),
            catchError(failure => of({ id, result: null, failure })),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ id, result, failure }) => {
        if (this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id) return;
        this.loading.set(false);

        if (!result) {
          if (failure instanceof HttpErrorResponse && failure.status === 409) {
            this.recoverInitializedState(id);
          }
          this.error.set(
            this.errorText(
              failure,
              'Fully Customised Custom Retention draft is unavailable.',
            ),
          );
          return;
        }

        this.draft.set(result);
        this.refreshConfigState(id);
      });
  }
}

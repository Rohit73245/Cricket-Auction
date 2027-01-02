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
import { ExistingLeagueRetentionApiService } from '../../services/existing-league-retention-api';
import type {
  ExistingLeagueRetentionInitializedState,
  ExistingLeagueRetentionInvitationItem,
  ExistingLeagueRetentionReadinessResult,
  ExistingLeagueRetentionSelection,
  ExistingLeagueRetentionSetupResult,
  ExistingLeagueRetentionTeamDecisionResult,
} from '../../services/existing-league-retention-response';

@Component({
  selector: 'app-existing-league-retention-setup',
  imports: [RouterLink, FormsModule],
  templateUrl: './existing-league-retention-setup.html',
  styleUrl: '../league-selection/league-selection.css',
})
export class ExistingLeagueRetentionSetup implements OnInit {
  private readonly api = inject(ExistingLeagueRetentionApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly routeChanged = new Subject<void>();

  readonly auctionId = signal('');
  readonly setup = signal<ExistingLeagueRetentionSetupResult | null>(null);
  readonly initializedState = signal<ExistingLeagueRetentionInitializedState | null>(null);
  readonly readiness = signal<ExistingLeagueRetentionReadinessResult | null>(null);
  readonly invitations = signal<readonly ExistingLeagueRetentionInvitationItem[]>([]);
  readonly teamDecision = signal<ExistingLeagueRetentionTeamDecisionResult | null>(null);

  readonly loading = signal(true);
  readonly error = signal('');
  readonly statusMessage = signal('');
  readonly actionError = signal('');
  readonly busy = signal(false);
  readonly finalized = signal(false);

  readonly selectedTeams = signal<readonly string[]>([]);
  readonly excludedPlayerIds = signal<readonly string[]>([]);
  readonly queueMode = signal<FreshSquadQueueMode | null>(null);

  readonly inviteTeamCode = signal('');
  readonly inviteRecipientId = signal('');

  readonly decisionTeamCode = signal('');
  readonly draftSalaries = signal<Record<string, string>>({});

  readonly canSaveConfiguration = computed(() => {
    const mode = this.queueMode();
    return (
      !this.busy() &&
      !this.finalized() &&
      this.setup() !== null &&
      this.selectedTeams().length >= 2 &&
      (mode === 'ALL_PLAYERS' || mode === 'SET_WISE')
    );
  });

  readonly canFinalize = computed(() => {
    const r = this.readiness();
    return !this.busy() && !this.finalized() && r !== null && r.readyToInitialize;
  });

  readonly releasedPoolPlayers = computed(() => {
    const s = this.setup();
    if (!s) return [];
    const excluded = new Set(this.excludedPlayerIds());
    return s.players.filter(
      p => (p.isOfficialAuctionListed || p.isEligibleReleasedPlayer) && !excluded.has(p.playerId),
    );
  });

  isTeamSelected(code: string): boolean {
    return this.selectedTeams().includes(code);
  }

  toggleTeam(code: string): void {
    if (this.busy() || this.finalized()) return;
    this.selectedTeams.update(list =>
      list.includes(code) ? list.filter(item => item !== code) : [...list, code],
    );
  }

  isPlayerExcluded(playerId: string): boolean {
    return this.excludedPlayerIds().includes(playerId);
  }

  toggleExcludedPlayer(playerId: string): void {
    if (this.busy() || this.finalized()) return;
    this.excludedPlayerIds.update(list =>
      list.includes(playerId) ? list.filter(item => item !== playerId) : [...list, playerId],
    );
  }

  setQueueMode(mode: FreshSquadQueueMode): void {
    if (this.busy() || this.finalized()) return;
    this.queueMode.set(mode);
  }

  saveConfiguration(): void {
    const current = this.setup();
    const mode = this.queueMode();
    if (!current || !mode || !this.canSaveConfiguration()) return;

    this.busy.set(true);
    this.statusMessage.set('');
    this.actionError.set('');

    defer(() =>
      this.api.saveConfiguration(current.auctionId, current.revision, {
        selectedTeamCodes: [...this.selectedTeams()],
        excludedPlayerIds: [...this.excludedPlayerIds()],
        queueMode: mode,
      }),
    )
      .pipe(
        switchMap(() => defer(() => this.api.readSetup(current.auctionId))),
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: updated => {
          this.setup.set(updated);
          this.restoreConfig(updated);
          this.busy.set(false);
          this.statusMessage.set('Configuration saved and verified.');
          this.refreshReadiness(updated.auctionId);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to save configuration.'));
        },
      });
  }

  refreshReadiness(id = this.auctionId()): void {
    if (!id) return;
    defer(() => this.api.readReadiness(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: result => this.readiness.set(result),
        error: () => this.readiness.set(null),
      });
  }

  refreshInvitations(id = this.auctionId()): void {
    if (!id) return;
    defer(() => this.api.listInvitations(id))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => this.invitations.set(res.invitations),
        error: () => this.invitations.set([]),
      });
  }

  sendInvitation(): void {
    const current = this.setup();
    if (!current || !current.contentDigest || current.revision < 1 || this.busy()) return;
    const teamCode = this.inviteTeamCode().trim();
    const recipientId = this.inviteRecipientId().trim();
    if (!teamCode || !recipientId) return;

    this.busy.set(true);
    this.actionError.set('');
    this.statusMessage.set('');

    defer(() =>
      this.api.createInvitation(current.auctionId, {
        teamCode,
        recipientId,
        draftRevision: current.revision,
        draftDigest: current.contentDigest!,
      }),
    )
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.inviteRecipientId.set('');
          this.statusMessage.set(`Invitation sent for ${teamCode}.`);
          this.refreshReadiness(current.auctionId);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to create invitation.'));
        },
      });
  }

  acceptInvitation(invitationId: string): void {
    const id = this.auctionId();
    if (!id || this.busy()) return;
    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.acceptInvitation(id, invitationId))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.statusMessage.set('Ownership invitation accepted.');
          this.refreshInvitations(id);
          this.refreshReadiness(id);
        },
        error: err => {
          this.busy.set(false);
          this.actionError.set(this.errorText(err, 'Unable to accept invitation.'));
        },
      });
  }

  revokeInvitation(invitationId: string): void {
    const id = this.auctionId();
    if (!id || this.busy()) return;
    this.busy.set(true);
    this.actionError.set('');

    defer(() => this.api.revokeInvitation(id, invitationId))
      .pipe(takeUntil(this.routeChanged), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.statusMessage.set('Invitation revoked.');
          this.refreshReadiness(id);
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
          const mapSalaries: Record<string, string> = {};
          for (const sel of result.selections) {
            mapSalaries[sel.playerId] = sel.salary;
          }
          this.draftSalaries.set(mapSalaries);
          this.busy.set(false);
        },
        error: err => {
          this.busy.set(false);
          this.teamDecision.set(null);
          this.actionError.set(this.errorText(err, 'Unable to load team retention decision.'));
        },
      });
  }

  setPlayerSalary(playerId: string, salary: string): void {
    this.draftSalaries.update(current => ({ ...current, [playerId]: salary }));
  }

  submitTeamDecision(): void {
    const decision = this.teamDecision();
    if (!decision || decision.finalized || this.busy()) return;

    const selections: ExistingLeagueRetentionSelection[] = Object.entries(
      this.draftSalaries(),
    )
      .filter(([, salary]) => salary.trim().length > 0)
      .map(([playerId, salary]) => ({ playerId, salary: salary.trim() }));

    this.busy.set(true);
    this.actionError.set('');
    this.statusMessage.set('');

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
          this.refreshReadiness(decision.auctionId);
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
    this.statusMessage.set('');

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
          this.setup.set(null);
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
          // Leave existing error or locked banner visible without inventing state.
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

  private restoreConfig(result: ExistingLeagueRetentionSetupResult): void {
    if (!result.configuration) {
      this.selectedTeams.set([]);
      this.excludedPlayerIds.set([]);
      this.queueMode.set(null);
      return;
    }
    this.selectedTeams.set([...result.configuration.selectedTeamCodes]);
    this.excludedPlayerIds.set([...result.configuration.excludedPlayerIds]);
    this.queueMode.set(result.configuration.queueMode);
  }

  private reset(): void {
    this.routeChanged.next();
    this.setup.set(null);
    this.initializedState.set(null);
    this.readiness.set(null);
    this.invitations.set([]);
    this.teamDecision.set(null);
    this.selectedTeams.set([]);
    this.excludedPlayerIds.set([]);
    this.queueMode.set(null);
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
        return 'You are not authorized for this Existing League Custom Retention action.';
      }
      if (err.status === 409) {
        return 'This draft is locked, finalized, or out of sync with the current revision.';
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
          return defer(() => this.api.readSetup(id)).pipe(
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
              'Existing League Custom Retention setup is unavailable.',
            ),
          );
          return;
        }

        this.setup.set(result);
        this.restoreConfig(result);
        if (result.revision > 0) {
          this.refreshReadiness(id);
          this.refreshInvitations(id);
        }
      });
  }
}

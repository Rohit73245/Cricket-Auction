import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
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
import { OfficialRetentionApiService } from '../../services/official-retention-api';
import {
  decimalToMinorUnits,
  type OfficialRetentionInitializedRetainedPlayer,
  type OfficialRetentionInitializedState,
  type OfficialRetentionPlayer,
  type OfficialRetentionSetupResult,
  type OfficialRetentionTeam,
} from '../../services/official-retention-response';

interface InitializedConfirmationTeam extends OfficialRetentionTeam {
  readonly retainedPlayers?: readonly OfficialRetentionInitializedRetainedPlayer[];
}

interface InitializedConfirmation {
  readonly auctionId: string;
  readonly name: string;
  readonly leagueId: string;
  readonly season: string;
  readonly currency: string;
  readonly teamPurse: string;
  readonly queueMode: FreshSquadQueueMode;
  readonly rulebookVersion: number;
  readonly datasetVersion: number;
  readonly rulebookDigest: string;
  readonly datasetDigest: string;
  readonly configurationLockedAt: string | null;
  readonly queueFinalizedAt?: string | null;
  readonly recoveredFromServer: boolean;
  readonly teams: readonly InitializedConfirmationTeam[];
  readonly retainedPlayerCount: number;
  readonly excludedNonParticipatingRetainedCount: number;
  readonly eligiblePoolCount: number;
}

@Component({
  selector: 'app-official-retention-setup',
  imports: [RouterLink],
  templateUrl: './official-retention-setup.html',
  styleUrl: '../league-selection/league-selection.css',
})
export class OfficialRetentionSetup implements OnInit {
  private readonly api = inject(OfficialRetentionApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  private readonly routeChanged = new Subject<void>();

  readonly setup = signal<OfficialRetentionSetupResult | null>(null);
  readonly initialized = signal<InitializedConfirmation | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');

  readonly selectedTeams = signal<readonly string[]>([]);
  readonly queueMode = signal<FreshSquadQueueMode | null>(null);

  readonly saving = signal(false);
  readonly saveMessage = signal('');
  readonly saveError = signal('');

  readonly initializing = signal(false);
  readonly initializeError = signal('');

  readonly finalizingQueue = signal(false);
  readonly queueFinalizeError = signal('');
  readonly queueFinalizeMessage = signal('');

  readonly isLocked = computed(
    () => this.initialized() !== null || !this.setup(),
  );

  readonly selectedTeamSet = computed(
    () => new Set(this.selectedTeams()),
  );

  readonly participatingTeams = computed(() => {
    const data = this.setup();
    const selected = this.selectedTeamSet();
    if (!data) return [];
    return data.teams.filter(team => selected.has(team.teamCode));
  });

  readonly selectionValid = computed(() => {
    const data = this.setup();
    const selected = this.selectedTeams();
    if (!data || selected.length < 2) return false;
    const official = new Set(data.teams.map(team => team.teamCode));
    return (
      new Set(selected).size === selected.length &&
      selected.every(code => official.has(code))
    );
  });

  readonly selectedTeamFinancesComplete = computed(() => {
    const data = this.setup();
    if (!data || !this.selectionValid()) return false;
    const purseMinor = decimalToMinorUnits(data.rulebook.teamPurse);

    return this.participatingTeams().every(team => {
      if (
        team.officialTotalSpent === null ||
        team.officialRemainingPurse === null ||
        team.officialRetainedCount === null
      ) {
        return false;
      }

      return (
        decimalToMinorUnits(team.officialTotalSpent) +
          decimalToMinorUnits(team.officialRemainingPurse) === purseMinor
      );
    });
  });

  readonly queueModeValid = computed(
    () =>
      this.queueMode() === 'ALL_PLAYERS' ||
      this.queueMode() === 'SET_WISE',
  );

  readonly participatingRetainedPlayers = computed(() => {
    const data = this.setup();
    const selected = this.selectedTeamSet();
    if (!data) return [];
    return data.players.filter(
      player =>
        player.officialRetainedTeamCode !== null &&
        selected.has(player.officialRetainedTeamCode),
    );
  });

  readonly participatingRetainedByTeam = computed(() => {
    const grouped = new Map<string, OfficialRetentionPlayer[]>();
    for (const player of this.participatingRetainedPlayers()) {
      const code = player.officialRetainedTeamCode;
      if (code === null) continue;
      const list = grouped.get(code) ?? [];
      list.push(player);
      grouped.set(code, list);
    }
    return grouped;
  });

  readonly nonParticipatingRetainedCount = computed(() => {
    const data = this.setup();
    const selected = this.selectedTeamSet();
    if (!data) return 0;
    return data.players.filter(
      player =>
        player.officialRetainedTeamCode !== null &&
        !selected.has(player.officialRetainedTeamCode),
    ).length;
  });

  readonly eligiblePoolPlayers = computed(() => {
    const data = this.setup();
    if (!data) return [];
    return data.players.filter(
      player =>
        player.officialRetainedTeamCode === null &&
        player.isOfficialAuctionListed,
    );
  });

  readonly poolValid = computed(
    () => this.eligiblePoolPlayers().length > 0,
  );

  readonly retainedCountMatchesTeams = computed(() => {
    if (!this.selectionValid()) return false;
    const byTeam = this.participatingRetainedByTeam();
    return this.participatingTeams().every(team => {
      if (team.officialRetainedCount === null) return false;
      const players = byTeam.get(team.teamCode) ?? [];
      return players.length === team.officialRetainedCount;
    });
  });

  readonly configurationMatchesServer = computed(() => {
    const saved = this.setup()?.configuration;
    if (!saved) return false;
    return (
      saved.queueMode === this.queueMode() &&
      this.sameTeamSet(saved.selectedTeamCodes, this.selectedTeams()) &&
      saved.excludedPlayerIds.length === 0
    );
  });

  readonly canSaveConfiguration = computed(
    () =>
      !this.loading() &&
      !this.saving() &&
      !this.initializing() &&
      !this.isLocked() &&
      this.selectionValid() &&
      this.queueModeValid() &&
      this.poolValid() &&
      this.selectedTeamFinancesComplete() &&
      this.retainedCountMatchesTeams(),
  );

  readonly canInitialize = computed(
    () =>
      this.canSaveConfiguration() &&
      this.configurationMatchesServer(),
  );

  isSelected(teamCode: string): boolean {
    return this.selectedTeams().includes(teamCode);
  }

  toggleTeam(teamCode: string): void {
    const data = this.setup();
    if (
      !data ||
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.isLocked() ||
      !data.teams.some(team => team.teamCode === teamCode)
    ) {
      return;
    }

    this.saveMessage.set('');
    this.saveError.set('');
    this.initializeError.set('');
    this.selectedTeams.update(current =>
      current.includes(teamCode)
        ? current.filter(code => code !== teamCode)
        : [...current, teamCode],
    );
  }

  setQueueMode(mode: FreshSquadQueueMode): void {
    if (
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.isLocked() ||
      (mode !== 'ALL_PLAYERS' && mode !== 'SET_WISE')
    ) {
      return;
    }

    this.saveMessage.set('');
    this.saveError.set('');
    this.initializeError.set('');
    this.queueMode.set(mode);
  }

  retainedPlayersForTeam(teamCode: string): readonly OfficialRetentionPlayer[] {
    return this.participatingRetainedByTeam().get(teamCode) ?? [];
  }

  formatAmount(currency: string, amount: string | null): string {
    return amount === null ? 'N/A' : `${currency} ${amount}`;
  }

  formatOverseas(value: boolean | null): string {
    if (value === null) return 'N/A';
    return value ? 'Overseas' : 'Domestic';
  }

  formatQueueMode(mode: FreshSquadQueueMode | null): string {
    if (mode === 'ALL_PLAYERS') return 'All Players';
    if (mode === 'SET_WISE') return 'Set-wise';
    return 'Not selected';
  }

  shortDigest(digest: string): string {
    return digest.length > 16 ? `${digest.slice(0, 12)}…${digest.slice(-4)}` : digest;
  }

  saveConfiguration(): void {
    const before = this.setup();
    const queueMode = this.queueMode();

    if (!before || !queueMode || !this.canSaveConfiguration()) return;

    const id = before.auctionId;
    if (this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id) {
      return;
    }

    const input = {
      selectedTeamCodes: [...this.selectedTeams()],
      excludedPlayerIds: [] as const,
      queueMode,
    };

    this.saving.set(true);
    this.saveMessage.set('');
    this.saveError.set('');
    this.initializeError.set('');

    defer(() => this.api.saveConfiguration(id, input))
      .pipe(
        switchMap(() => defer(() => this.api.readDraft(id))),
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: after => {
          try {
            if (
              this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id ||
              after.auctionId !== id ||
              after.snapshots.rulebookId !== before.snapshots.rulebookId ||
              after.snapshots.datasetId !== before.snapshots.datasetId ||
              after.snapshots.rulebookDigest !== before.snapshots.rulebookDigest ||
              after.snapshots.datasetDigest !== before.snapshots.datasetDigest ||
              after.configuration === null ||
              after.configuration.queueMode !== input.queueMode ||
              after.configuration.excludedPlayerIds.length !== 0 ||
              !this.sameTeamSet(
                after.configuration.selectedTeamCodes,
                input.selectedTeamCodes,
              )
            ) {
              throw new Error('Saved configuration verification mismatch.');
            }

            this.restoreFromSetup(after);
            this.setup.set(after);
            this.saveMessage.set('Official Retention configuration saved and verified.');
          } catch {
            this.clearDraftState(
              'Saved Official Retention configuration could not be verified. Reload the page.',
            );
          } finally {
            this.saving.set(false);
          }
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.saveError.set(this.saveErrorMessage(err));
        },
      });
  }

  initializeDraft(): void {
    const before = this.setup();
    const queueMode = this.queueMode();

    if (!before || !queueMode || !this.canInitialize()) return;

    const id = before.auctionId;
    if (this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id) {
      return;
    }

    const confirmation: InitializedConfirmation = Object.freeze({
      auctionId: before.auctionId,
      name: before.name,
      leagueId: before.snapshots.leagueId,
      season: before.snapshots.season,
      currency: before.rulebook.currency,
      teamPurse: before.rulebook.teamPurse,
      queueMode,
      rulebookVersion: before.snapshots.rulebookVersion,
      datasetVersion: before.snapshots.datasetVersion,
      rulebookDigest: before.snapshots.rulebookDigest,
      datasetDigest: before.snapshots.datasetDigest,
      configurationLockedAt: null,
      recoveredFromServer: false,
      teams: Object.freeze([...this.participatingTeams()]),
      retainedPlayerCount: this.participatingRetainedPlayers().length,
      excludedNonParticipatingRetainedCount:
        this.nonParticipatingRetainedCount(),
      eligiblePoolCount: this.eligiblePoolPlayers().length,
    });

    this.initializing.set(true);
    this.initializeError.set('');
    this.saveMessage.set('');
    this.saveError.set('');

    defer(() => this.api.initializeDraft(id))
      .pipe(
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: result => {
          if (
            this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id ||
            result.auctionId !== id ||
            result.initialized !== true
          ) {
            this.initializing.set(false);
            this.clearDraftState(
              'Initialization response could not be verified. Do not retry initialization until you verify the draft status.',
            );
            return;
          }

          // Post-initialization GET /drafts/:id is rejected (409) because the
          // draft is now locked. Do not re-fetch or retry initialization.
          this.initializing.set(false);
          this.setup.set(null);
          this.initialized.set(confirmation);
        },
        error: (err: unknown) => {
          this.initializing.set(false);
          this.initializeError.set(this.initializeErrorMessage(err));
        },
      });
  }

  private sameTeamSet(
    actual: readonly string[],
    expected: readonly string[],
  ): boolean {
    if (actual.length !== expected.length) return false;
    const set = new Set(expected);
    return new Set(actual).size === actual.length && actual.every(code => set.has(code));
  }

  private restoreFromSetup(data: OfficialRetentionSetupResult): void {
    const config = data.configuration;
    if (config === null) {
      this.selectedTeams.set([]);
      this.queueMode.set(null);
      return;
    }

    const official = new Set(data.teams.map(team => team.teamCode));
    if (
      config.excludedPlayerIds.length !== 0 ||
      !config.selectedTeamCodes.every(code => official.has(code))
    ) {
      throw new Error('Saved Official Retention configuration is invalid.');
    }

    this.selectedTeams.set([...config.selectedTeamCodes]);
    this.queueMode.set(config.queueMode);
  }

  private clearDraftState(message: string): void {
    this.setup.set(null);
    this.selectedTeams.set([]);
    this.queueMode.set(null);
    this.error.set(message);
  }

  private resetRouteState(): void {
    this.routeChanged.next();
    this.setup.set(null);
    this.initialized.set(null);
    this.selectedTeams.set([]);
    this.queueMode.set(null);

    this.loading.set(true);
    this.saving.set(false);
    this.initializing.set(false);

    this.error.set('');
    this.saveMessage.set('');
    this.saveError.set('');
    this.initializeError.set('');
  }

  finalizeQueue(): void {
    const confirmed = this.initialized();
    if (!confirmed || confirmed.queueFinalizedAt || this.finalizingQueue()) {
      return;
    }

    this.finalizingQueue.set(true);
    this.queueFinalizeError.set('');
    this.queueFinalizeMessage.set('');

    defer(() => this.api.finalizeQueue(confirmed.auctionId))
      .pipe(
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: result => {
          this.finalizingQueue.set(false);
          this.initialized.update(curr =>
            curr ? { ...curr, queueFinalizedAt: result.queueFinalizedAt } : curr,
          );
          this.queueFinalizeMessage.set(
            `Queue permanently finalized (${result.queuedPlayerCount} players).`,
          );
        },
        error: err => {
          this.finalizingQueue.set(false);
          this.queueFinalizeError.set(
            err instanceof HttpErrorResponse && err.status === 409
              ? 'Queue is already finalized or cannot be locked in its current state.'
              : 'Unable to finalize Official Retention queue.',
          );
        },
      });
  }

  private confirmationFromRecovered(
    state: OfficialRetentionInitializedState,
  ): InitializedConfirmation {
    return Object.freeze({
      auctionId: state.auctionId,
      name: state.name,
      leagueId: state.snapshots.leagueId,
      season: state.snapshots.season,
      currency: state.rulebook.currency,
      teamPurse: state.rulebook.teamPurse,
      queueMode: state.configuration.queueMode,
      rulebookVersion: state.snapshots.rulebookVersion,
      datasetVersion: state.snapshots.datasetVersion,
      rulebookDigest: state.snapshots.rulebookDigest,
      datasetDigest: state.snapshots.datasetDigest,
      configurationLockedAt: state.configurationLockedAt,
      recoveredFromServer: true,
      teams: state.teams,
      retainedPlayerCount: state.retainedPlayerCount,
      excludedNonParticipatingRetainedCount:
        state.excludedNonParticipatingRetainedCount,
      eligiblePoolCount: state.eligiblePoolCount,
    });
  }

  private loadErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 401 || err.status === 403) {
        return 'You are not authorized to access this Official Retention draft.';
      }
      if (err.status === 409) {
        return 'Official Retention draft is unavailable for editing and could not be recovered as a locked initialized draft.';
      }
      if (err.status === 400) {
        return 'Invalid Official Retention draft identifier.';
      }
    }
    return 'Official Retention setup is unavailable.';
  }

  private saveErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 401 || err.status === 403) {
        return 'You are not authorized to update this Official Retention draft.';
      }
      if (err.status === 400) {
        return 'Configuration conflicts with the official retained roster or player pool.';
      }
      if (err.status === 409) {
        return 'This Official Retention draft can no longer be modified.';
      }
    }
    return 'Unable to save Official Retention configuration. Please review your selections and try again.';
  }

  private initializeErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 401 || err.status === 403) {
        return 'You are not authorized to initialize this Official Retention draft.';
      }
      if (err.status === 409) {
        return 'Initialization was rejected. The draft may already be initialized or its configuration may be incomplete.';
      }
    }
    return 'Initialization could not be confirmed. Do not retry automatically; verify the draft state first.';
  }

  ngOnInit(): void {
    this.route.paramMap
      .pipe(
        map(params => (params.get('id') ?? '').toLowerCase()),
        distinctUntilChanged(),
        switchMap(id => {
          this.resetRouteState();

          return defer(() => this.api.readDraft(id)).pipe(
            map(result => ({
              id,
              result,
              recovered: null as OfficialRetentionInitializedState | null,
              failure: null as unknown,
            })),
            catchError(draftFailure => {
              if (
                draftFailure instanceof HttpErrorResponse &&
                draftFailure.status === 409
              ) {
                return defer(() => this.api.readInitialized(id)).pipe(
                  map(recovered => ({
                    id,
                    result: null as OfficialRetentionSetupResult | null,
                    recovered,
                    failure: null as unknown,
                  })),
                  catchError(recoveryFailure =>
                    of({
                      id,
                      result: null as OfficialRetentionSetupResult | null,
                      recovered: null as OfficialRetentionInitializedState | null,
                      failure: recoveryFailure,
                    }),
                  ),
                );
              }

              return of({
                id,
                result: null as OfficialRetentionSetupResult | null,
                recovered: null as OfficialRetentionInitializedState | null,
                failure: draftFailure,
              });
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ id, result, recovered, failure }) => {
        if (this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id) {
          return;
        }

        if (recovered) {
          if (recovered.auctionId !== id || recovered.initialized !== true) {
            this.loading.set(false);
            this.error.set('Recovered Official Retention state could not be verified.');
            return;
          }

          this.setup.set(null);
          this.initialized.set(this.confirmationFromRecovered(recovered));
          this.loading.set(false);
          return;
        }

        if (!result || result.auctionId !== id) {
          this.loading.set(false);
          this.error.set(this.loadErrorMessage(failure));
          return;
        }

        try {
          this.restoreFromSetup(result);
          this.setup.set(result);
        } catch {
          this.clearDraftState('Saved Official Retention configuration is invalid.');
        }

        this.loading.set(false);
      });
  }
}

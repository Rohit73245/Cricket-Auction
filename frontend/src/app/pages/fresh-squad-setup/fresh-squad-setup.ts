import {
  Component, DestroyRef, OnInit, computed, inject, signal,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  defer,
  distinctUntilChanged,
  map,
  of,
  Subject,
  switchMap,
  takeUntil,
} from 'rxjs';
import {
  FreshSquadApiService,
  FreshSquadSetupResult,
  FreshSquadQueueMode,
  FreshSquadConfigurationInput,
} from '../../services/fresh-squad-api';

@Component({
  selector: 'app-fresh-squad-setup',
  imports: [RouterLink],
  templateUrl: './fresh-squad-setup.html',
  styleUrl: '../league-selection/league-selection.css',
})
export class FreshSquadSetup implements OnInit {
  private readonly api = inject(FreshSquadApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  readonly setup = signal<FreshSquadSetupResult | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  private readonly routeChanged = new Subject<void>();

  readonly saving = signal(false);
  readonly initializing = signal(false);
  readonly finalizing = signal(false);
  readonly finalizationMessage = signal('');

  readonly canFinalize = computed(() => {
    const data = this.setup();
    const mode = this.queueMode();

    if (
      !data ||
      !mode ||
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.finalizing() ||
      data.auction.configurationLockedAt === null ||
      data.auction.queueFinalizedAt !== null ||
      !this.configurationMatchesServer() ||
      !this.selectionValid() ||
      !this.queueModeValid() ||
      !this.playerPoolValid()
    ) return false;

    try {
      this.verifyInitialization(
        data,
        data,
        this.selectedTeams(),
        this.excludedPlayerIds(),
        mode,
        this.includedPlayerCount(),
      );

      return true;
    } catch {
      return false;
    }
  });

  finalizeAuctionQueue(): void {
    const before = this.setup();
    const mode = this.queueMode();

    if (!before || !mode || !this.canFinalize()) return;

    const id = before.auction.id;

    if (
      this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id
    ) return;

    const teams = [...this.selectedTeams()];
    const exclusions = [...this.excludedPlayerIds()];
    const playerCount = this.includedPlayerCount();

    this.finalizing.set(true);
    this.finalizationMessage.set('');
    this.initializationMessage.set('');

    const fail = () => {
      this.finalizing.set(false);
      this.setup.set(null);
      this.selectedTeams.set([]);
      this.excludedPlayerIds.set([]);
      this.queueMode.set(null);
      this.error.set(
        'Queue finalization could not be confirmed. Reload before retrying.',
      );
    };

    defer(() => this.api.finalizeQueue(id))
      .pipe(
        switchMap(result => {
          if (
            !result ||
            result.auctionId !== id ||
            result.datasetId !== before.auction.datasetId ||
            result.queueMode !== mode ||
            result.playerCount !== playerCount ||
            result.status !== 'DRAFT' ||
            result.phase !== 'IDLE' ||
            typeof result.queueFinalizedAt !== 'string' ||
            !Number.isFinite(Date.parse(result.queueFinalizedAt))
          ) {
            throw new Error('Invalid finalization response.');
          }

          return defer(() => this.api.getSetup(id)).pipe(
            map(after => ({ result, after })),
          );
        }),
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ result, after }) => {
          try {
            if (
              this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id ||
              after.auction.queueFinalizedAt !== result.queueFinalizedAt ||
              after.auction.configurationLockedAt !==
                before.auction.configurationLockedAt ||
              after.auction.status !== 'DRAFT' ||
              after.auction.phase !== 'IDLE'
            ) {
              throw new Error('Finalization confirmation mismatch.');
            }

            this.verifyInitialization(
              before,
              {
                ...after,
                auction: {
                  ...after.auction,
                  queueFinalizedAt: null,
                },
              },
              teams,
              exclusions,
              mode,
              playerCount,
            );

            for (const team of before.initializedTeams) {
              const persisted = after.initializedTeams.find(
                candidate => candidate.teamCode === team.teamCode,
              );

              if (!persisted || persisted.id !== team.id) {
                throw new Error('Initialized team identity changed.');
              }
            }

            this.restoreSelection(after);
            this.restoreQueueMode(after);
            this.restoreExclusions(after);
            this.setup.set(after);
            this.finalizationMessage.set(
              'Auction queue finalized and verified. Auction remains a draft.',
            );
            this.finalizing.set(false);
          } catch {
            fail();
          }
        },
        error: fail,
      });
  }
  readonly initializationMessage = signal('');

  readonly configurationMatchesServer = computed(() => {
    const data = this.setup();

    return !!data &&
      this.sameIds(
        data.auction.selectedTeams,
        this.selectedTeams(),
      ) &&
      this.sameIds(
        data.auction.excludedPlayerIds,
        this.excludedPlayerIds(),
      ) &&
      data.auction.queueMode === this.queueMode();
  });

  readonly canInitialize = computed(() =>
    this.canSaveConfiguration() &&
    !this.initializing() &&
    this.configurationMatchesServer() &&
    this.setup()?.initializedTeams.length === 0 &&
    this.setup()?.initializedPlayerCount === 0,
  );

  private minorUnits(value: string): bigint {
    if (
      typeof value !== 'string' ||
      !/^[0-9]+(?:[.][0-9]{1,2})?$/.test(value) ||
      value.trim() !== value
    ) {
      throw new Error('Invalid monetary amount.');
    }

    const [whole, fraction = ''] = value.split('.');

    return BigInt(whole) * 100n +
      BigInt(fraction.padEnd(2, '0'));
  }

  private verifyInitialization(
    before: FreshSquadSetupResult,
    after: FreshSquadSetupResult,
    expectedTeams: readonly string[],
    expectedExclusions: readonly string[],
    expectedMode: FreshSquadQueueMode,
    expectedPlayers: number,
  ): void {
    if (
      after.auction.id !== before.auction.id ||
      after.auction.datasetId !== before.auction.datasetId ||
      after.auction.rulebookId !== before.auction.rulebookId ||
      after.dataset.contentDigest !== before.dataset.contentDigest ||
      after.rulebook.contentDigest !== before.rulebook.contentDigest ||
      after.auction.configurationLockedAt === null ||
      after.auction.queueFinalizedAt !== null ||
      !this.sameIds(after.auction.selectedTeams, expectedTeams) ||
      !this.sameIds(after.auction.excludedPlayerIds, expectedExclusions) ||
      after.auction.queueMode !== expectedMode ||
      after.initializedPlayerCount !== expectedPlayers ||
      !this.sameIds(
        after.initializedTeams.map(team => team.teamCode),
        expectedTeams,
      )
    ) {
      throw new Error('Initialization confirmation mismatch.');
    }

    const purse = this.minorUnits(before.rulebook.teamPurse);

    if (
      purse <= 0n ||
      this.minorUnits(after.rulebook.teamPurse) !== purse ||
      after.rulebook.currency !== before.rulebook.currency
    ) {
      throw new Error('Rulebook purse mismatch.');
    }

    for (const team of after.initializedTeams) {
      if (
        this.minorUnits(team.totalPurse) !== purse ||
        this.minorUnits(team.remainingPurse) !== purse ||
        this.minorUnits(team.retentionDeduction) !== 0n
      ) {
        throw new Error('Invalid initialized team purse.');
      }
    }
  }

  initializeAuction(): void {
    const before = this.setup();
    const mode = this.queueMode();

    if (!before || !mode || !this.canInitialize()) return;

    const id = before.auction.id;

    if (
      this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id
    ) return;

    const teams = [...this.selectedTeams()];
    const exclusions = [...this.excludedPlayerIds()];
    const playerCount = this.includedPlayerCount();

    this.initializing.set(true);
    this.initializationMessage.set('');
    this.saveMessage.set('');

    const fail = () => {
      this.initializing.set(false);
      this.setup.set(null);
      this.selectedTeams.set([]);
      this.excludedPlayerIds.set([]);
      this.queueMode.set(null);
      this.error.set(
        'Initialization could not be confirmed. Reload before retrying.',
      );
    };

    defer(() => this.api.initializeDraft(id))
      .pipe(
        switchMap(() => defer(() => this.api.getSetup(id))),
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: after => {
          try {
            if (
              this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id
            ) {
              throw new Error('Auction route changed.');
            }

            this.verifyInitialization(
              before, after, teams, exclusions, mode, playerCount,
            );

            this.restoreSelection(after);
            this.restoreQueueMode(after);
            this.restoreExclusions(after);
            this.setup.set(after);
            this.initializationMessage.set(
              'Teams and players initialized. Full purse verified.',
            );
            this.initializing.set(false);
          } catch {
            fail();
          }
        },
        error: fail,
      });
  }
  readonly saveError = signal('');
  readonly saveMessage = signal('');

  readonly canSaveConfiguration = computed(() =>
    !this.loading() &&
    !this.saving() &&
    !this.initializing() &&
    !this.configurationLocked() &&
    this.selectionValid() &&
    this.queueModeValid() &&
    this.playerPoolValid(),
  );

  private sameIds(
    actual: unknown,
    expected: readonly string[],
  ): boolean {
    return Array.isArray(actual) &&
      actual.length === expected.length &&
      new Set(actual).size === actual.length &&
      actual.every(id => expected.includes(id));
  }

  saveConfiguration(): void {
    const data = this.setup();
    const queueMode = this.queueMode();

    if (
      !data ||
      !queueMode ||
      !this.canSaveConfiguration()
    ) return;

    const id = data.auction.id;

    if (this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id) {
      return;
    }

    const input: FreshSquadConfigurationInput = {
      selectedTeamCodes: [...this.selectedTeams()],
      excludedPlayerIds: [...this.excludedPlayerIds()],
      queueMode,
    };

    this.saving.set(true);
    this.saveError.set('');
    this.saveMessage.set('');

    defer(() => this.api.saveConfiguration(id, input))
      .pipe(
        switchMap(() => defer(() => this.api.getSetup(id))),
        takeUntil(this.routeChanged),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: result => {
          try {
            if (
              this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id ||
              result.auction.id !== id ||
              result.auction.datasetId !== data.auction.datasetId ||
              result.auction.rulebookId !== data.auction.rulebookId ||
              !this.sameIds(
                result.auction.selectedTeams,
                input.selectedTeamCodes,
              ) ||
              !this.sameIds(
                result.auction.excludedPlayerIds,
                input.excludedPlayerIds,
              ) ||
              result.auction.queueMode !== input.queueMode
            ) {
              throw new Error('Configuration confirmation mismatch.');
            }

            this.restoreSelection(result);
            this.restoreQueueMode(result);
            this.restoreExclusions(result);
            this.setup.set(result);
            this.saveMessage.set('Configuration saved and verified.');
          } catch {
            this.setup.set(null);
            this.selectedTeams.set([]);
            this.excludedPlayerIds.set([]);
            this.queueMode.set(null);
            this.error.set(
              'Saved configuration could not be verified. Reload the page.',
            );
          } finally {
            this.saving.set(false);
          }
        },
        error: () => {
          this.saving.set(false);
          this.setup.set(null);
          this.selectedTeams.set([]);
          this.excludedPlayerIds.set([]);
          this.queueMode.set(null);
          this.error.set(
            'Configuration could not be confirmed. Reload before retrying.',
          );
        },
      });
  }
  readonly selectedTeams = signal<readonly string[]>([]);
  readonly queueMode = signal<FreshSquadQueueMode | null>(null);

  readonly excludedPlayerIds = signal<readonly string[]>([]);

  readonly eligiblePlayers = computed(() =>
    (this.setup()?.officialPlayers ?? []).filter(player =>
      player.isOfficialAuctionListed ||
      player.isEligibleReleasedPlayer ||
      player.officialRetainedTeamCode !== null
    ),
  );

  readonly includedPlayerCount = computed(() =>
    this.eligiblePlayers().filter(player =>
      !this.excludedPlayerIds().includes(player.playerId)
    ).length,
  );

  readonly playerPoolValid = computed(() => {
    const eligible = new Set(
      this.eligiblePlayers().map(player => player.playerId),
    );
    const excluded = this.excludedPlayerIds();

    return this.includedPlayerCount() > 0 &&
      new Set(excluded).size === excluded.length &&
      excluded.every(id => eligible.has(id));
  });

  isExcluded(playerId: string): boolean {
    return this.excludedPlayerIds().includes(playerId);
  }

  togglePlayerExclusion(playerId: string): void {
    if (
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.configurationLocked() ||
      !this.eligiblePlayers().some(
        player => player.playerId === playerId
      )
    ) return;

    this.saveMessage.set('');
    this.saveError.set('');
    this.excludedPlayerIds.update(current =>
      current.includes(playerId)
        ? current.filter(id => id !== playerId)
        : [...current, playerId],
    );
  }

  private restoreExclusions(data: FreshSquadSetupResult): void {
    const saved = data.auction.excludedPlayerIds;

    if (saved === null) {
      if (
        data.auction.configurationLockedAt !== null ||
        data.auction.queueFinalizedAt !== null
      ) {
        throw new Error('Locked configuration has no exclusion list.');
      }

      this.excludedPlayerIds.set([]);
      return;
    }

    const eligible = new Set(
      data.officialPlayers.filter(player =>
        player.isOfficialAuctionListed ||
        player.isEligibleReleasedPlayer ||
        player.officialRetainedTeamCode !== null
      ).map(player => player.playerId),
    );

    if (
      !Array.isArray(saved) ||
      saved.some(id =>
        typeof id !== 'string' || !eligible.has(id)
      ) ||
      new Set(saved).size !== saved.length ||
      (eligible.size > 0 && saved.length === eligible.size)
    ) {
      throw new Error('Invalid saved player exclusions.');
    }

    this.excludedPlayerIds.set([...saved]);
  }

  readonly queueModeValid = computed(() =>
    this.queueMode() === 'ALL_PLAYERS' ||
    this.queueMode() === 'SET_WISE',
  );

  setQueueMode(mode: FreshSquadQueueMode): void {
    if (
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.configurationLocked() ||
      (mode !== 'ALL_PLAYERS' && mode !== 'SET_WISE')
    ) return;

    this.saveMessage.set('');
    this.saveError.set('');
    this.queueMode.set(mode);
  }

  private restoreQueueMode(data: FreshSquadSetupResult): void {
    const mode = data.auction.queueMode;

    if (
      mode !== null &&
      mode !== 'ALL_PLAYERS' &&
      mode !== 'SET_WISE'
    ) {
      throw new Error('Invalid saved queue mode.');
    }

    if (
      mode === null &&
      (
        data.auction.configurationLockedAt !== null ||
        data.auction.queueFinalizedAt !== null
      )
    ) {
      throw new Error('Locked configuration has no queue mode.');
    }

    this.queueMode.set(mode);
  }

  readonly configurationLocked = computed(() => {
    const data = this.setup();

    return !data ||
      data.auction.configurationLockedAt !== null ||
      data.auction.queueFinalizedAt !== null;
  });

  readonly selectionValid = computed(() => {
    const data = this.setup();
    const selected = this.selectedTeams();

    if (!data || selected.length < 2) return false;

    const official = new Set(
      data.officialTeams.map(team => team.teamCode),
    );

    return new Set(selected).size === selected.length &&
      selected.every(code => official.has(code));
  });

  private restoreSelection(data: FreshSquadSetupResult): void {
    const saved = data.auction.selectedTeams;

    if (saved === null) {
      this.selectedTeams.set([]);
      return;
    }

    const official = new Set(
      data.officialTeams.map(team => team.teamCode),
    );

    if (
      !Array.isArray(saved) ||
      saved.some(code =>
        typeof code !== 'string' || !official.has(code)
      ) ||
      new Set(saved).size !== saved.length
    ) {
      throw new Error('Invalid saved team selection.');
    }

    this.selectedTeams.set([...saved]);
  }

  isSelected(code: string): boolean {
    return this.selectedTeams().includes(code);
  }

  toggleTeam(code: string): void {
    const data = this.setup();

    if (
      !data ||
      this.loading() ||
      this.saving() ||
      this.initializing() ||
      this.configurationLocked() ||
      !data.officialTeams.some(team => team.teamCode === code)
    ) return;

    this.saveMessage.set('');
    this.saveError.set('');
    this.selectedTeams.update(current =>
      current.includes(code)
        ? current.filter(item => item !== code)
        : [...current, code],
    );
  }

  private resetRouteState(): void {
    this.routeChanged.next();

    this.setup.set(null);
    this.selectedTeams.set([]);
    this.excludedPlayerIds.set([]);
    this.queueMode.set(null);

    this.loading.set(true);
    this.saving.set(false);
    this.initializing.set(false);
    this.finalizing.set(false);

    this.error.set('');
    this.saveError.set('');
    this.saveMessage.set('');
    this.initializationMessage.set('');
    this.finalizationMessage.set('');
  }

  ngOnInit(): void {
    this.route.paramMap
      .pipe(
        map(params => (params.get('id') ?? '').toLowerCase()),
        distinctUntilChanged(),
        switchMap(id => {
          this.resetRouteState();

          return defer(() => this.api.getSetup(id)).pipe(
            map(result => ({ id, result })),
            catchError(() => of({ id, result: null })),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ id, result }) => {
        if (
          this.route.snapshot.paramMap.get('id')?.toLowerCase() !== id
        ) {
          return;
        }

        if (!result || result.auction.id !== id) {
          this.loading.set(false);
          this.error.set('Fresh Squad setup is unavailable.');
          return;
        }

        try {
          this.restoreSelection(result);
          this.restoreQueueMode(result);
          this.restoreExclusions(result);
          this.setup.set(result);
        } catch {
          this.setup.set(null);
          this.selectedTeams.set([]);
          this.queueMode.set(null);
          this.excludedPlayerIds.set([]);
          this.error.set('Saved auction configuration is invalid.');
        }

        this.loading.set(false);
      });
  }
}

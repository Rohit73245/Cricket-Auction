import { Dialog, DialogModule, DialogRef } from '@angular/cdk/dialog';
import { TeamSquadDialog, TeamSquadDialogData } from '../../components/team-squad-dialog/team-squad-dialog';

import { getTeamIdentity } from '../../data/team-identity';
import { getTeamSquad, getOverseasCount } from '../../utils/auction-squad';

import { FitText } from '../../directives/fit-text';
import { formatAuctionPrice } from '../../utils/auction-price';
import { AuctionResult, mergeAuctionResults } from '../../utils/auction-results';
import { Component, OnDestroy, OnInit, computed, effect, inject, signal, ElementRef, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { forkJoin, Subscription } from 'rxjs';

import {
  Auction,
  AuctionPlayer,
  AuctionService,
  AuctionTeam,
} from '../../services/auction';

import {
  AuctionRealtimeService,
  AuctionRealtimeState,
} from '../../services/auction-realtime';

import {
  CustomRetentionRtmApiService,
  type RtmDecisionCommandPayload,
  type RtmStateResponse,
} from '../../services/custom-retention-rtm-api';

import { RtmDecisionPanel } from '../../components/rtm-decision-panel/rtm-decision-panel';

import { PlayerService, PlayerSeasonStats } from '../../services/player';

type PlayerStat = {
  label: string;
  value: string;
};

type PlayerWithExtras = AuctionPlayer['player'] & {
  photoUrl?: string | null;
  statistics?: unknown;
};

@Component({
  selector: 'app-auction-details',
  imports: [RouterLink, FitText, DialogModule, RtmDecisionPanel],
  templateUrl: './auction-details.html',
  styleUrl: './auction-details.css',
})
export class AuctionDetails implements OnInit, OnDestroy {
  private readonly dialog = inject(Dialog);
  private squadDialogRef: DialogRef<unknown, TeamSquadDialog> | null = null;

  private readonly route = inject(ActivatedRoute);
  private readonly auctionService = inject(AuctionService);
  private readonly realtime = inject(AuctionRealtimeService);
  private readonly rtmApi = inject(CustomRetentionRtmApiService);

  rtmState = signal<RtmStateResponse | null>(null);
  rtmBusy = signal(false);
  rtmError = signal('');

  auction = signal<Auction | null>(null);
  private readonly playerService = inject(PlayerService);

  seasonStats = signal<PlayerSeasonStats | null>(null);
  statsLoading = signal(false);
  statsError = signal(false);

  private readonly statsKey = computed(() => {
    const auction = this.auction();
    const player = this.livePlayer();

    return auction?.mode === 'EXISTING_LEAGUE' &&
      auction.leagueId === 'IPL' &&
      auction.season && player
      ? `${player.player.id}/${auction.season}`
      : null;
  });

  loading = signal(true);
  error = signal('');
  realtimeError = signal('');
  connected = signal(false);

  livePlayer = signal<AuctionPlayer | null>(null);
  teams = signal<AuctionTeam[]>([]);

  completedResults = signal<AuctionResult[]>([]);
  readonly teamCardDetails = computed(() => {
    const auction = this.auction();
    const results = this.completedResults();
    const rules = auction?.leagueRules;

    return new Map(this.teams().map(team => {
      const identity = getTeamIdentity(
        auction?.leagueId ?? '',
        auction?.season ?? '',
        team.teamCode,
      );

      const squad = getTeamSquad(results, team.id);

      const overseas = getOverseasCount(
        squad,
        auction?.mode === 'EXISTING_LEAGUE'
          ? auction.leagueId
          : null,
      );

      const total = Number(team.totalPurse);
      const remaining = Number(team.remainingPurse);

      const pursePercentage =
        Number.isFinite(total) &&
        Number.isFinite(remaining) &&
        total > 0 &&
        remaining >= 0 &&
        remaining <= total
          ? (remaining / total) * 100
          : null;

      return [team.id, {
        name: auction?.mode === 'EXISTING_LEAGUE'
          && identity.name !== team.teamCode
          ? identity.name
          : team.teamName,
        short: team.teamCode,
        color: identity.color,
        logo: identity.logo,
        pursePercentage,
        squadSize: squad.length,
        squadLabel: rules?.maximumSquadSize != null
          ? `${squad.length}/${rules.maximumSquadSize}`
          : `${squad.length}`,
        overseasLabel: overseas === null
          ? 'N/A'
          : rules?.maximumOverseasPlayers != null
            ? `${overseas}/${rules.maximumOverseasPlayers}`
            : `${overseas}`,
      }] as const;
    }));
  });

  recentResults = computed(() => this.completedResults().slice(0, 5));
  showAllResults = signal(false);
  resultSearch = signal('');
  private readonly resultsList =
    viewChild<ElementRef<HTMLElement>>('resultsList');

  displayedResults = computed(() => {
    if (!this.showAllResults()) return this.recentResults();

    const query = this.resultSearch().trim().toLowerCase();

    return this.completedResults().filter(result =>
      result.player.name.toLowerCase().includes(query),
    );
  });

  toggleResults(): void {
    this.updateResultSearch('');
    this.showAllResults.update(value => !value);
  }

  updateResultSearch(value: string): void {
    this.resultSearch.set(value);

    const list = this.resultsList()?.nativeElement;
    if (list) list.scrollTop = 0;
  }

  currentBid = signal<{
    amount: number | string;
    teamId: string;
    teamName: string;
  } | null>(null);


  selectedTeamId = signal('');
  bidSubmitting = signal(false);
  bidError = signal('');
  bidMessage = signal('');

  secondsRemaining = signal(0);
  activityMessage = signal('');

  private readonly subscriptions: Subscription[] = [];
  private metadataRevision = 0;
  private pendingAuctionMetadata: Partial<Auction> = {};
  private readonly metadataFieldRevisions = new Map<keyof Auction, number>();
  private auctionRequestSequence = 0;
  private acceptedAuctionRequest = 0;
  private biddingStateRevision = 0;

  private pendingEarlyBid: {
    playerId: string;
    amount: number | string;
    teamId: string;
    teamName: string;
    biddingEndsAt: string;
  } | null = null;
  private teamStateRevision = 0;
  private teamSnapshotRevision = 0;

  private readonly pendingTeamUpdates = new Map<
    string,
    {
      revision: number;
      teamId?: string;
      teamName: string;
      remainingPurse: number | string;
      team?: AuctionTeam;
    }
  >();
  private refreshRequestSequence = 0;
  private acceptedRefreshRequest = 0;
  private refreshSubscription: Subscription | null = null;
  private bidRequestSubscription: Subscription | null = null;
  private biddingEndsAt: string | null = null;
  private countdownInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect((onCleanup) => {
      const key = this.statsKey();

      this.seasonStats.set(null);
      this.statsError.set(false);
      this.statsLoading.set(!!key);

      if (!key) return;

      const [playerId, season] = key.split('/');

      const subscription = this.playerService
        .getSeasonStats(playerId, season)
        .subscribe({
          next: (stats) => {
            if (this.statsKey() !== key) return;
            this.seasonStats.set(stats);
            this.statsLoading.set(false);
          },
          error: () => {
            if (this.statsKey() !== key) return;
            this.statsError.set(true);
            this.statsLoading.set(false);
          },
        });

      onCleanup(() => subscription.unsubscribe());
    });
  }

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');

    if (!id) {
      this.error.set('Auction ID is missing.');
      this.loading.set(false);
      return;
    }

    this.subscriptions.push(
      this.realtime.connection$.subscribe((connected) => {
        this.connected.set(connected);

        if (connected) {
          this.refreshAuctionState(id);
        }
      }),

      this.realtime.state$.subscribe((state) => this.applyState(state)),

      this.realtime.bid$.subscribe((event) => {
        if (this.isTerminalAuction()) return;

        const currentPlayer = this.livePlayer();

        if (
          currentPlayer &&
          currentPlayer.player.id !== event.player.id
        ) {
          return;
        }

        if (
          !currentPlayer &&
          this.completedResults().some(
            result => result.player.id === event.player.id,
          )
        ) {
          return;
        }

        this.biddingStateRevision++;

        if (!currentPlayer) {
          this.pendingEarlyBid = {
            playerId: event.player.id,
            amount: event.amount,
            teamId: event.team.id,
            teamName: event.team.teamName,
            biddingEndsAt: event.biddingEndsAt,
          };
        } else {
          this.pendingEarlyBid = null;
        }
        this.currentBid.set({
          amount: event.amount,
          teamId: event.team.id,
          teamName: event.team.teamName,
        });

        this.bidError.set('');
        this.bidMessage.set('Bid accepted successfully.');

        this.activityMessage.set(
          `${event.team.teamName} bid ${this.formatBid(event.amount)}.`,
        );

        this.setBiddingEnd(event.biddingEndsAt);

        // Refresh the authoritative auction state after the accepted bid.
        this.refreshAuctionState(id);
      }),

      this.realtime.playerLive$.subscribe((event) => {
        if (this.isTerminalAuction()) return;

        this.pendingEarlyBid = null;
        this.biddingStateRevision++;
        this.mergeAuctionMetadata({
          phase: event.phase,
          preparationEndsAt: null,
          currentSetNumber: event.player.setNumber,
        });

        this.livePlayer.set(event.player);
        this.currentBid.set(null);
        this.bidError.set('');
        this.bidMessage.set('');

        this.activityMessage.set(
          `${event.player.player.name} is now live.`,
        );

        this.setBiddingEnd(event.biddingEndsAt);
      }),

      this.realtime.playerSold$.subscribe((event) => {
        this.mergeResults([event.result]);

        if (this.isTerminalAuction()) return;

        const currentPlayer = this.livePlayer();

        if (
          currentPlayer &&
          currentPlayer.id !== event.result.id
        ) {
          return;
        }

        if (
          this.pendingEarlyBid?.playerId === event.result.player.id
        ) {
          this.pendingEarlyBid = null;
        }

        this.biddingStateRevision++;
        this.mergeAuctionMetadata({ phase: event.phase });
        this.livePlayer.set(null);
        this.currentBid.set(null);
        this.bidMessage.set('');
        this.bidError.set('');

        this.activityMessage.set(
          `${event.player.name} sold to ${event.team.teamName} for ${this.formatBid(event.soldPrice)}.`,
        );

        this.setBiddingEnd(null);
      }),

      this.realtime.playerUnsold$.subscribe((event) => {
        this.mergeResults([event.player]);

        if (this.isTerminalAuction()) return;

        const currentPlayer = this.livePlayer();

        if (
          currentPlayer &&
          currentPlayer.id !== event.player.id
        ) {
          return;
        }

        if (
          this.pendingEarlyBid?.playerId === event.player.player.id
        ) {
          this.pendingEarlyBid = null;
        }

        this.biddingStateRevision++;
        this.mergeAuctionMetadata({ phase: event.phase });
        this.livePlayer.set(null);
        this.currentBid.set(null);
        this.bidMessage.set('');
        this.bidError.set('');

        this.activityMessage.set(
          `${event.player.player.name} marked unsold.`,
        );

        this.setBiddingEnd(null);
      }),

      this.realtime.teamUpdated$.subscribe((event) => {
        this.applyRealtimeTeamUpdate(event);
      }),

      this.realtime.status$.subscribe((event) => {
        this.mergeAuctionMetadata({
          ...event.auction,
          status: event.status,
          phase: event.phase ?? event.auction?.phase,
        });

        if (
          event.status === 'COMPLETED' ||
          event.status === 'CANCELLED'
        ) {
          this.biddingStateRevision++;
          this.clearLiveBiddingState();
        }
      }),

      ...(this.realtime.rtmUpdated$
        ? [this.realtime.rtmUpdated$.subscribe(() => {
            this.refreshRtmState(id);
          })]
        : []),

      this.realtime.error$.subscribe((message) =>
        this.realtimeError.set(message),
      ),
    );

    this.realtime.connectToAuction(id);

    const requestRevision = this.metadataRevision;
    const requestSequence = ++this.auctionRequestSequence;

    this.subscriptions.push(this.auctionService.getAuction(id).subscribe({
      next: (auction) => {
        this.applyRestAuction(auction, requestRevision, requestSequence);
        this.loading.set(false);
      },
      error: (err) => {
        this.error.set(
          err.status === 404
            ? 'Auction not found.'
            : 'Could not load auction. Check that your backend is running.',
        );

        this.loading.set(false);
      },
    }));
  }

  ngOnDestroy(): void {
    this.bidRequestSubscription?.unsubscribe();
    this.bidRequestSubscription = null;
    this.bidSubmitting.set(false);

    this.refreshSubscription?.unsubscribe();
    this.refreshSubscription = null;

    this.squadDialogRef?.close();
    this.squadDialogRef = null;

    this.subscriptions.forEach((subscription) =>
      subscription.unsubscribe(),
    );

    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
    }

    this.realtime.leaveAuction();
  }

  private refreshAuctionState(id: string): void {
    const requestRevision = this.metadataRevision;
    const requestSequence = ++this.auctionRequestSequence;

    const biddingRevision = this.biddingStateRevision;
    const teamRevision = this.teamStateRevision;
    const refreshSequence = ++this.refreshRequestSequence;

    this.refreshSubscription?.unsubscribe();

    this.refreshSubscription = forkJoin({
      auction: this.auctionService.getAuction(id),
      teams: this.auctionService.getAuctionTeams(id),
      players: this.auctionService.getAuctionPlayers(id),
    }).subscribe({
      next: ({ auction, teams, players }) => {
        this.mergeResults(players);

        if (refreshSequence < this.acceptedRefreshRequest) return;

        this.acceptedRefreshRequest = refreshSequence;

        this.applyRestAuction(
          auction,
          requestRevision,
          requestSequence,
        );

        this.applyRestTeams(teams, teamRevision);

        if (this.isTerminalAuction()) {
          this.clearLiveBiddingState();
        } else if (biddingRevision === this.biddingStateRevision) {
          const livePlayer =
            players.find(player => player.status === 'LIVE') ?? null;

          const pendingBid = this.pendingEarlyBid;

          const pendingPlayerSettled =
            pendingBid !== null &&
            players.some(
              player =>
                player.player.id === pendingBid.playerId &&
                (
                  player.status === 'SOLD' ||
                  player.status === 'UNSOLD'
                ),
            );

          if (
            pendingBid &&
            !livePlayer &&
            this.auction()?.status === 'ACTIVE' &&
            this.auction()?.phase === 'BIDDING' &&
            !pendingPlayerSettled &&
            Date.parse(pendingBid.biddingEndsAt) > Date.now()
          ) {
            // Keep accepted bid information privately until
            // the matching LIVE player can be recovered.
            this.livePlayer.set(null);
            this.currentBid.set(null);
            this.setBiddingEnd(null);
            this.loading.set(false);
            return;
          }

          this.livePlayer.set(livePlayer);

          if (
            pendingBid &&
            livePlayer?.player.id === pendingBid.playerId
          ) {
            const latestRestBid = livePlayer.bids?.[0];

            const restDeadline = Date.parse(
              livePlayer.biddingEndsAt ?? '',
            );

            const pendingDeadline = Date.parse(
              pendingBid.biddingEndsAt,
            );

            const restHasNewerBid =
              latestRestBid !== undefined &&
              Number(latestRestBid.amount) >=
                Number(pendingBid.amount) &&
              restDeadline >= pendingDeadline;

            this.pendingEarlyBid = null;

            if (!restHasNewerBid) {
              this.currentBid.set({
                amount: pendingBid.amount,
                teamId: pendingBid.teamId,
                teamName: pendingBid.teamName,
              });

              this.setBiddingEnd(
                pendingBid.biddingEndsAt,
              );

              this.loading.set(false);
              return;
            }
          }

          this.pendingEarlyBid = null;

          const latestBid = livePlayer?.bids?.[0];

          this.currentBid.set(
            latestBid
              ? {
                  amount: latestBid.amount,
                  teamId: latestBid.team.id,
                  teamName: latestBid.team.teamName,
                }
              : null,
          );

          this.setBiddingEnd(livePlayer?.biddingEndsAt ?? null);
        }

        this.loading.set(false);
      },
      error: () => {
        this.realtimeError.set(
          'Could not refresh the auction after reconnecting.',
        );
      },
    });
  }

  private setSynchronizedTeams(teams: AuctionTeam[]): void {
    this.teams.set(teams);

    if (
      !this.selectedTeamId() ||
      !teams.some(team => team.id === this.selectedTeamId())
    ) {
      this.selectedTeamId.set(teams[0]?.id ?? '');
    }
  }

  private applyRealtimeTeamUpdate(event: {
    teamName: string;
    remainingPurse: number | string;
    team?: AuctionTeam;
  }): void {
    const revision = ++this.teamStateRevision;

    const currentTeams = this.teams();

    const matchingTeams = currentTeams.filter(
      team => team.teamName === event.teamName,
    );

    const existingTeam = event.team
      ? currentTeams.find(team => team.id === event.team?.id)
      : matchingTeams.length === 1
        ? matchingTeams[0]
        : undefined;

    const teamId = event.team?.id ?? existingTeam?.id;
    const teamName = event.team?.teamName ?? event.teamName;

    const key = teamId
      ? `id:${teamId}`
      : `name:${teamName}`;

    const previous = this.pendingTeamUpdates.get(key);

    if (teamId) {
      this.pendingTeamUpdates.delete(`name:${teamName}`);
    }

    this.pendingTeamUpdates.set(key, {
      revision,
      teamId,
      teamName,
      remainingPurse: event.remainingPurse,
      team: event.team ?? previous?.team,
    });

    if (event.team) {
      const updatedTeam = {
        ...event.team,
        remainingPurse: event.remainingPurse,
      };

      const exists = currentTeams.some(
        team => team.id === updatedTeam.id,
      );

      this.setSynchronizedTeams(
        exists
          ? currentTeams.map(team =>
              team.id === updatedTeam.id ? updatedTeam : team,
            )
          : [...currentTeams, updatedTeam],
      );

      return;
    }

    if (existingTeam) {
      this.setSynchronizedTeams(
        currentTeams.map(team =>
          team.id === existingTeam.id
            ? { ...team, remainingPurse: event.remainingPurse }
            : team,
        ),
      );
    }
  }

  private applyRestTeams(
    teams: AuctionTeam[],
    requestRevision: number,
  ): void {
    // A complete realtime snapshot received during this request
    // supersedes the older REST collection.
    if (this.teamSnapshotRevision > requestRevision) return;

    let merged = [...teams];

    const updates = [...this.pendingTeamUpdates.entries()]
      .sort((a, b) => a[1].revision - b[1].revision);

    for (const [key, update] of updates) {
      if (update.revision <= requestRevision) {
        this.pendingTeamUpdates.delete(key);
        continue;
      }

      const matchingTeams = merged.filter(
        team => team.teamName === update.teamName,
      );

      const existingTeam = update.teamId
        ? merged.find(team => team.id === update.teamId)
        : matchingTeams.length === 1
          ? matchingTeams[0]
          : undefined;

      if (existingTeam) {
        merged = merged.map(team =>
          team.id === existingTeam.id
            ? {
                ...team,
                ...update.team,
                remainingPurse: update.remainingPurse,
              }
            : team,
        );

        this.pendingTeamUpdates.delete(key);
      } else if (update.team) {
        merged.push({
          ...update.team,
          remainingPurse: update.remainingPurse,
        });

        this.pendingTeamUpdates.delete(key);
      }
    }

    this.setSynchronizedTeams(merged);
  }

  private isTerminalAuction(): boolean {
    const status = this.auction()?.status
      ?? this.pendingAuctionMetadata.status;

    return status === 'COMPLETED' || status === 'CANCELLED';
  }

  private clearLiveBiddingState(): void {
    this.pendingEarlyBid = null;
    this.livePlayer.set(null);
    this.currentBid.set(null);
    this.bidMessage.set('');
    this.bidError.set('');
    this.setBiddingEnd(null);
  }

  private mergeResults(players: AuctionResult[]): void {
    this.completedResults.update(existing =>
      mergeAuctionResults(existing, players),
    );
  }

  private mergeAuctionMetadata(patch: Partial<Auction>): void {
    const metadata: Partial<Auction> = {
      ...(patch.status !== undefined
        ? { status: patch.status }
        : {}),
      ...(patch.phase !== undefined
        ? { phase: patch.phase }
        : {}),
      ...(patch.currentSetNumber !== undefined
        ? { currentSetNumber: patch.currentSetNumber }
        : {}),
      ...(patch.preparationEndsAt !== undefined
        ? { preparationEndsAt: patch.preparationEndsAt }
        : {}),
    };

    const fields = Object.keys(metadata) as (keyof Auction)[];

    if (fields.length === 0) return;

    const revision = ++this.metadataRevision;

    for (const field of fields) {
      this.metadataFieldRevisions.set(field, revision);
    }

    this.pendingAuctionMetadata = {
      ...this.pendingAuctionMetadata,
      ...metadata,
    };

    this.auction.update(auction =>
      auction ? { ...auction, ...metadata } : auction,
    );
  }

  private applyRestAuction(
    auction: Auction,
    requestRevision: number,
    requestSequence: number,
  ): void {
    if (requestSequence < this.acceptedAuctionRequest) return;

    const current = this.auction();
    const pending = this.pendingAuctionMetadata;

    const preserve = (field: keyof Auction): boolean =>
      (!current && pending[field] !== undefined) ||
      (this.metadataFieldRevisions.get(field) ?? 0) > requestRevision;

    this.auction.set({
      ...auction,
      ...(preserve('status') && pending.status !== undefined
        ? { status: pending.status }
        : {}),
      ...(preserve('phase') && pending.phase !== undefined
        ? { phase: pending.phase }
        : {}),
      ...(preserve('currentSetNumber') &&
          pending.currentSetNumber !== undefined
        ? { currentSetNumber: pending.currentSetNumber }
        : {}),
      ...(preserve('preparationEndsAt') &&
          pending.preparationEndsAt !== undefined
        ? { preparationEndsAt: pending.preparationEndsAt }
        : {}),
    });

    this.acceptedAuctionRequest = requestSequence;
  }

  private applyState(state: AuctionRealtimeState): void {
    this.pendingEarlyBid = null;
    this.biddingStateRevision++;
    this.teamSnapshotRevision = ++this.teamStateRevision;
    this.pendingTeamUpdates.clear();
    this.mergeResults(state.players);
    this.mergeAuctionMetadata(state.auction);

    this.setSynchronizedTeams(state.teams);

    if (this.isTerminalAuction()) {
      this.clearLiveBiddingState();
      return;
    }

    this.livePlayer.set(state.currentPlayer);

    const latestBid = state.currentPlayer?.bids?.[0];

    this.currentBid.set(
      latestBid
        ? {
            amount: latestBid.amount,
            teamId: latestBid.team.id,
            teamName: latestBid.team.teamName,
          }
        : null,
    );

    this.setBiddingEnd(state.biddingEndsAt);
  }

  openTeamSquad(teamId: string, event: Event): void {
    event.stopPropagation();

    if (this.squadDialogRef) return;

    const data: TeamSquadDialogData = {
      teamId,
      teams: this.teams,
      results: this.completedResults,
      auction: this.auction,
      secondsRemaining: this.secondsRemaining,
      hasLivePlayer: computed(() => !!this.livePlayer()),
      connected: this.connected,
    };

    const ref = this.dialog.open<unknown, TeamSquadDialogData, TeamSquadDialog>(
      TeamSquadDialog,
      {
        data,
        width: '640px',
        maxWidth: 'calc(100vw - 24px)',
        panelClass: 'team-squad-overlay',
        backdropClass: 'team-squad-backdrop',
        ariaLabelledBy: 'squad-dialog-title',
        autoFocus: 'first-tabbable',
        restoreFocus: true,
        disableClose: false,
        hasBackdrop: true,
      },
    );

    this.squadDialogRef = ref;

    ref.closed.subscribe(() => {
      this.squadDialogRef = null;
    });
  }

  selectTeam(teamId: string): void {
    this.selectedTeamId.set(teamId);
    this.bidError.set('');
    this.bidMessage.set('');
  }

  selectedTeam(): AuctionTeam | null {
    return (
      this.teams().find((team) => team.id === this.selectedTeamId()) ?? null
    );
  }

  playerPhotoUrl(): string | null {
    const player = this.livePlayer()?.player as PlayerWithExtras | undefined;
    return player?.photoUrl || null;
  }

  playerInitials(): string {
    const name = this.livePlayer()?.player.name?.trim();

    if (!name) {
      return 'CR';
    }

    return name
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  }

  playerStatsLabel(): string {
    if (this.auction()?.mode === 'CUSTOM') {
      return 'PLAYER STATISTICS';
    }

    const key = this.statsKey();
    const record = this.seasonStats();

    if (!key) return 'N/A';
    if (this.statsLoading()) return 'LOADING STATISTICS';
    if (this.statsError()) return 'STATISTICS UNAVAILABLE';

    if (!record?.verified || !record.sourceType ||
        !record.statistics ||
        record.displayStatus === 'N/A' ||
        key !== `${record.playerId}/${record.season}`) {
      return 'N/A';
    }

    const labels: Record<string, string> = {
      IPL: 'IPL',
      T20: 'T20',
      SMAT: 'SMAT',
      DOMESTIC_T20: 'DOMESTIC T20',
      VIJAY_HAZARE: 'VHT',
      LIST_A: 'LIST A',
      U19_T20: 'U19 INTERNATIONAL T20',
      U19_ODI: 'U19 INTERNATIONAL ODI',
      ODI: 'ODI',
    };

    return `${labels[record.sourceType]} ${record.careerComplete ? 'CAREER' : 'RECORDS'}`;
  }

  playerStats(): PlayerStat[] {
    if (this.auction()?.mode === 'EXISTING_LEAGUE') {
      const player = this.livePlayer()?.player;
      const record = this.seasonStats();

      if (!player || !record?.verified || !record.statistics ||
          this.statsKey() !== `${record.playerId}/${record.season}`) {
        return [];
      }

      const stats = record.statistics;

      const stat = (label: string, value: number | string | null | undefined): PlayerStat => ({
        label,
        value: String(value ?? 'N/A'),
      });

      const matches = stat('Matches', stats['matches']);
      const runs = stat('Runs', stats['runs']);
      const wickets = stat('Wickets', stats['wickets']);
      const strikeRate = stat('Strike Rate',
        stats['battingStrikeRate'] ?? stats['strikeRate']);

      const best = stats['bestBowlingWickets'] != null &&
        stats['bestBowlingRuns'] != null &&
        Number(stats['ballsBowled']) > 0
        ? `${stats['bestBowlingWickets']}/${stats['bestBowlingRuns']}`
        : null;

      switch (player.role) {
        case 'BOWLER':
          return [matches, wickets,
            stat('Economy', stats['economy']),
            stat('Best Bowling', best)];

        case 'ALL_ROUNDER':
          return [matches, runs, wickets, strikeRate];

        case 'WICKET_KEEPER':
          return [matches, runs, strikeRate,
            stat('Stumpings', stats['stumpings'])];

        default:
          return [matches, runs,
            stat('Average', stats['battingAverage']),
            strikeRate];
      }
    }

    if (this.auction()?.mode !== 'CUSTOM') return [];

    const player = this.livePlayer()?.player as PlayerWithExtras | undefined;
    const statistics = player?.statistics;

    if (!statistics || typeof statistics !== 'object') {
      return [];
    }

    const result: PlayerStat[] = [];

    const addValues = (
      source: Record<string, unknown>,
      prefix = '',
    ): void => {
      for (const [key, value] of Object.entries(source)) {
        if (result.length >= 4) {
          return;
        }

        const label = prefix
          ? `${prefix} ${this.formatStatLabel(key)}`
          : this.formatStatLabel(key);

        if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          result.push({
            label,
            value: String(value),
          });
        } else if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value)
        ) {
          addValues(value as Record<string, unknown>, label);
        }
      }
    };

    if (!Array.isArray(statistics)) {
      addValues(statistics as Record<string, unknown>);
    }

    return result;
  }

  private formatStatLabel(value: string): string {
    return value
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  nextBidAmount(): number | null {
    const player = this.livePlayer();
    const rules = this.auction()?.bidIncrements;

    if (!player || !rules) {
      return null;
    }

    const bid = this.currentBid();

    if (!bid) {
      return Number(player.basePrice);
    }

    const currentAmount = Number(bid.amount);

    if (rules.mode === 'FIXED_EXACT') {
      const tier = rules.tiers?.find(
        item => item.below !== undefined &&
          currentAmount < item.below,
      );

      const increment = tier?.increment ??
        (rules.aboveLastTier?.mode === 'FIXED'
          ? rules.aboveLastTier.increment
          : undefined);

      return increment !== undefined &&
        Number.isFinite(increment) && increment > 0
        ? currentAmount + increment
        : null;
    }

    const tier = rules.tiers?.find(
      item => item.upTo !== undefined &&
        currentAmount <= Number(item.upTo),
    );

    if (tier) {
      return currentAmount + Number(tier.increment);
    }

    if (rules.aboveLastTier?.mode === 'AUCTIONEER_DISCRETION') {
      return currentAmount + Number(rules.aboveLastTier.minimumIncrement);
    }

    return null;
  }

  hasInsufficientPurse(): boolean {
    const team = this.selectedTeam();
    const amount = this.nextBidAmount();

    return (
      !!team &&
      amount !== null &&
      Number(team.remainingPurse) < amount
    );
  }

  canPlaceBid(): boolean {
    const team = this.selectedTeam();
    const amount = this.nextBidAmount();

    return !!(
      this.auction()?.status === 'ACTIVE' &&
      this.connected() &&
      this.livePlayer() &&
      team &&
      amount !== null &&
      Number(team.remainingPurse) >= amount &&
      this.currentBid()?.teamId !== team.id &&
      this.secondsRemaining() > 0 &&
      !this.bidSubmitting()
    );
  }

  placeBid(): void {
    if (!this.canPlaceBid()) {
      return;
    }

    const auctionId = this.auction()?.id;
    const teamId = this.selectedTeamId();
    const amount = this.nextBidAmount();

    if (!auctionId || !teamId || amount === null) {
      return;
    }

    const submittedPlayerId = this.livePlayer()?.id;
    const submittedRevision = this.biddingStateRevision;

    const isCurrentBidContext = (): boolean =>
      !this.isTerminalAuction() &&
      this.livePlayer()?.id === submittedPlayerId &&
      this.selectedTeamId() === teamId &&
      this.biddingStateRevision === submittedRevision;

    this.bidSubmitting.set(true);
    this.bidError.set('');
    this.bidMessage.set('');

    this.bidRequestSubscription?.unsubscribe();

    this.bidRequestSubscription = this.auctionService
      .placeBid(auctionId, { teamId, amount })
      .subscribe({
        next: () => {
          if (isCurrentBidContext()) {
            this.bidMessage.set(
              'Bid submitted. Waiting for live confirmation.',
            );
          }

          this.bidSubmitting.set(false);
        },
        error: (err: {
          error?: { message?: string | string[] };
          message?: string;
        }) => {
          if (!isCurrentBidContext()) {
            this.bidSubmitting.set(false);
            return;
          }

          const message = err.error?.message;

          this.bidError.set(
            Array.isArray(message)
              ? message.join(', ')
              : message || err.message || 'Unable to place bid.',
          );

          this.bidSubmitting.set(false);
        },
      });
  }

  formatPurse(amount: number | string): string {
    return this.formatBid(amount);
  }

  formatBid(amount: number | string): string {
    return formatAuctionPrice(
      amount,
      this.auction()?.leagueRules?.currency,
    );
  }

  refreshRtmState(auctionId = this.auction()?.id): void {
    if (!auctionId) return;
    this.rtmApi.readState(auctionId).subscribe({
      next: state => {
        this.rtmState.set(state);
        this.rtmError.set('');
      },
      error: () => {
        // Keep current state without inventing RTM state or breaking legacy rooms.
      },
    });
  }

  submitRtmCommand(payload: RtmDecisionCommandPayload): void {
    const id = this.auction()?.id;
    if (!id || this.rtmBusy()) return;
    this.rtmBusy.set(true);
    this.rtmError.set('');
    this.rtmApi.submitDecision(id, payload).subscribe({
      next: () => {
        this.rtmBusy.set(false);
        this.refreshRtmState(id);
      },
      error: () => {
        this.rtmBusy.set(false);
        this.rtmError.set('Unable to apply RTM decision. The window may have changed or expired.');
        this.refreshRtmState(id);
      },
    });
  }

  pauseRtm(): void {
    const id = this.auction()?.id;
    if (!id || this.rtmBusy()) return;
    this.rtmBusy.set(true);
    this.rtmError.set('');
    this.rtmApi.pauseRtm(id).subscribe({
      next: () => {
        this.rtmBusy.set(false);
        this.refreshRtmState(id);
      },
      error: () => {
        this.rtmBusy.set(false);
        this.rtmError.set('Unable to pause RTM window.');
      },
    });
  }

  resumeRtm(): void {
    const id = this.auction()?.id;
    if (!id || this.rtmBusy()) return;
    this.rtmBusy.set(true);
    this.rtmError.set('');
    this.rtmApi.resumeRtm(id).subscribe({
      next: () => {
        this.rtmBusy.set(false);
        this.refreshRtmState(id);
      },
      error: () => {
        this.rtmBusy.set(false);
        this.rtmError.set('Unable to resume RTM window.');
      },
    });
  }

  private setBiddingEnd(biddingEndsAt: string | null): void {
    this.biddingEndsAt = biddingEndsAt;
    this.updateCountdown();

    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }

    if (biddingEndsAt) {
      this.countdownInterval = setInterval(
        () => this.updateCountdown(),
        1000,
      );
    }
  }

  private updateCountdown(): void {
    this.secondsRemaining.set(
      this.biddingEndsAt
        ? Math.max(
            0,
            Math.ceil(
              (Date.parse(this.biddingEndsAt) - Date.now()) / 1000,
            ),
          )
        : 0,
    );
  }
}

import { BiddingRules } from '../../components/bidding-rules/bidding-rules';
import { formatAuctionPrice } from '../../utils/auction-price';
import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import {
  Auction,
  AuctionPlayer,
  EligiblePlayer,
  AuctionService
} from '../../services/auction';
import { getTeamIdentity } from '../../data/team-identity';

@Component({
  selector: 'app-auction-review',
  imports: [RouterLink, BiddingRules],
  templateUrl: './auction-review.html',
  styleUrl: './auction-review.css',
})
export class AuctionReview implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly service = inject(AuctionService);

  auction = signal<Auction | null>(null);
  eligible = signal<EligiblePlayer[]>([]);
  saved = signal<AuctionPlayer[]>([]);

  loading = signal(true);
  starting = signal(false);
  error = signal('');

  totalCount = computed(() => this.eligible().length);
  selectedCount = computed(() => this.saved().length);

  excludedCount = computed(() =>
    this.totalCount() - this.selectedCount()
  );

  teams = computed(() => {
    const a = this.auction();

    return (a?.selectedTeams ?? []).map(code =>
      getTeamIdentity(a?.leagueId ?? '', a?.season ?? '', code)
    );
  });

  validPool = computed(() => {
    const ids = new Set(this.eligible().map(p => p.playerId));
    const savedIds = this.saved().map(p => p.player.id);

    return savedIds.length > 0 &&
      new Set(savedIds).size === savedIds.length &&
      this.saved().every(p => p.status === 'QUEUED') &&
      savedIds.every(id => ids.has(id));
  });

  canStart = computed(() => {
    const a = this.auction();

    return !this.loading() &&
      !this.starting() &&
      a?.status === 'DRAFT' &&
      a.mode === 'EXISTING_LEAGUE' &&
      a.leagueRules?.verified === true &&
      a.leagueRules.leagueId === a.leagueId &&
      !!a.bidIncrements &&
      this.teams().length >= 2 &&
      this.validPool();
  });

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');

    if (!id) {
      this.error.set('Auction ID not found.');
      this.loading.set(false);
      return;
    }

    forkJoin({
      auction: this.service.getAuction(id),
      eligible: this.service.getEligiblePlayers(id),
      saved: this.service.getAuctionPlayers(id),
    }).subscribe({
      next: ({ auction, eligible, saved }) => {
        this.auction.set(auction);
        this.eligible.set(eligible);
        this.saved.set(saved);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('Unable to load auction review.');
        this.loading.set(false);
      },
    });
  }

  formatPurse(): string {
    const rules = this.auction()?.leagueRules;
    return rules ? formatAuctionPrice(rules.teamPurse, rules.currency) : 'N/A';
  }

  startAuction(): void {
    const a = this.auction();

    if (!a || !this.canStart()) return;

    if (!confirm(
      'Start this auction? Team and player selections will be locked.'
    )) return;

    this.starting.set(true);
    this.error.set('');

    this.service.startAuction(a.id).subscribe({
      next: updated => {
        this.auction.set(updated);
        this.starting.set(false);
        this.router.navigate(['/auctions', a.id]);
      },
      error: err => {
        this.starting.set(false);
        this.error.set(
          err.error?.message || 'Unable to start auction.'
        );
      },
    });
  }
}

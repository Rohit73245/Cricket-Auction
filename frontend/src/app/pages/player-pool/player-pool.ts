import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { Auction, AuctionService, EligiblePlayer } from '../../services/auction';

@Component({
  selector: 'app-player-pool',
  imports: [RouterLink],
  templateUrl: './player-pool.html',
  styleUrl: './player-pool.css',
})
export class PlayerPool implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly service = inject(AuctionService);

  auction = signal<Auction | null>(null);
  players = signal<EligiblePlayer[]>([]);
  selected = signal<Set<string>>(new Set());

  loading = signal(true);
  saving = signal(false);
  error = signal('');
  success = signal('');

  search = signal('');
  role = signal('');
  nationality = signal('');
  classification = signal('');
  selectionFilter = signal('');

  totalCount = computed(() => this.players().length);
  selectedCount = computed(() => this.selected().size);
  excludedCount = computed(() =>
    this.totalCount() - this.selectedCount()
  );

  editable = computed(() =>
    this.auction()?.status === 'DRAFT' &&
    this.auction()?.mode === 'EXISTING_LEAGUE' &&
    !this.loading() && !this.saving()
  );

  roles = computed(() =>
    [...new Set(this.players().map(p => p.player.role))].sort()
  );

  nationalities = computed(() =>
    [...new Set(this.players().map(p => p.player.nationality))].sort()
  );

  filteredPlayers = computed(() =>
    this.players().filter(p =>
      p.player.name.toLowerCase().includes(
        this.search().trim().toLowerCase()
      ) &&
      (!this.role() || p.player.role === this.role()) &&
      (!this.nationality() ||
        p.player.nationality === this.nationality()) &&
      (!this.classification() ||
        p.classification === this.classification()) &&
      (!this.selectionFilter() ||
        this.selected().has(p.playerId) ===
          (this.selectionFilter() === 'SELECTED'))
    )
  );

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
        this.players.set(eligible);

        const eligibleIds = new Set(
          eligible.map(p => p.playerId)
        );

        this.selected.set(new Set(
          saved.length
            ? saved.map(p => p.player.id)
                .filter(id => eligibleIds.has(id))
            : eligible.map(p => p.playerId)
        ));

        this.loading.set(false);
      },
      error: () => {
        this.error.set('Unable to load the player pool.');
        this.loading.set(false);
      },
    });
  }

  togglePlayer(id: string): void {
    if (!this.editable()) return;

    this.selected.update(current => {
      const next = new Set(current);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

    this.success.set('');
  }

  selectAll(): void {
    if (!this.editable()) return;
    this.selected.set(new Set(
      this.players().map(p => p.playerId)
    ));
    this.success.set('');
  }

  deselectAll(): void {
    if (!this.editable()) return;
    this.selected.set(new Set());
    this.success.set('');
  }

  clearFilters(): void {
    this.search.set('');
    this.role.set('');
    this.nationality.set('');
    this.classification.set('');
    this.selectionFilter.set('');
  }

  formatPrice(price: number | string): string {
    const value = Number(price);
    const currency = this.auction()?.leagueRules?.currency;

    if (currency === 'INR') {
      return value >= 10000000
        ? '₹' + value / 10000000 + ' Cr'
        : '₹' + value / 100000 + ' L';
    }

    return (currency ?? '') + ' ' + value.toLocaleString();
  }

  saveSelection(): void {
    const auction = this.auction();

    if (!auction || !this.editable() || !this.selectedCount()) {
      return;
    }

    this.saving.set(true);
    this.error.set('');
    this.success.set('');

    const ids = this.players()
      .filter(p => this.selected().has(p.playerId))
      .map(p => p.playerId);

    this.service.savePlayerPool(auction.id, ids).subscribe({
      next: result => {
        this.saving.set(false);
        this.success.set(
          result.selectedCount + ' players saved successfully.'
        );
        this.router.navigate(['/auctions', auction.id, 'review']);
      },
      error: err => {
        this.saving.set(false);
        this.error.set(
          err.error?.message || 'Unable to save player selection.'
        );
      },
    });
  }
}

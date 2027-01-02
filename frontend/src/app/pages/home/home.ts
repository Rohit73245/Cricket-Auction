import { FreshSquadDrafts } from './fresh-squad-drafts';

import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';

import { HISTORICAL_TEAMS } from '../../data/historical-teams';

import {
  Auction,
  AuctionService,
  CreateAuctionRequest,
} from '../../services/auction';

import { FreshSquadApiService } from '../../services/fresh-squad-api';
import { OfficialRetentionApiService } from '../../services/official-retention-api';
import { ExistingLeagueRetentionApiService } from '../../services/existing-league-retention-api';

interface LeagueOption {
  id: string;
  name: string;
}

@Component({
  selector: 'app-home',
  imports: [FreshSquadDrafts, FormsModule, RouterLink],
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class Home implements OnInit {
  private readonly auctionService = inject(AuctionService);
  private readonly router = inject(Router);
  private readonly freshSquadApi = inject(FreshSquadApiService);
  private readonly officialRetentionApi = inject(OfficialRetentionApiService);
  private readonly existingLeagueRetentionApi = inject(ExistingLeagueRetentionApiService);

  auctionFormat: 'FRESH_SQUAD' | 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION' =
    'FRESH_SQUAD';

  name = '';
  mode: CreateAuctionRequest['mode'] = 'EXISTING_LEAGUE';
  visibility: CreateAuctionRequest['visibility'] = 'PRIVATE';

  // Available leagues
  leagues: LeagueOption[] = [
    { id: 'IPL', name: 'Indian Premier League' },
    { id: 'PSL', name: 'Pakistan Super League' },
    { id: 'BBL', name: 'Big Bash League' },
    { id: 'SA20', name: 'SA20' },
    { id: 'HUNDRED_M', name: "The Hundred — Men's" },
    { id: 'HUNDRED_W', name: "The Hundred — Women's" },
    { id: 'ILT20', name: 'International League T20' },
    { id: 'MLC', name: 'Major League Cricket' },
    { id: 'WPL', name: "Women's Premier League" },
  ];

  selectedLeagueId = signal('IPL');
  selectedSeason = signal('');

  seasons = computed(() => {
    const seasonData =
      HISTORICAL_TEAMS[this.selectedLeagueId()] ?? {};

    return Object.keys(seasonData).sort((a, b) => {
      const yearA = Number(a.split('-')[0]);
      const yearB = Number(b.split('-')[0]);

      return yearB - yearA;
    });
  });

  auctions = signal<Auction[]>([]);
  loading = signal(false);
  saving = signal(false);
  message = signal('');
  error = signal('');

  constructor() {
    this.setLatestSeason();
  }

  ngOnInit(): void {
    this.loadAuctions();
  }

  setLatestSeason(): void {
    this.selectedSeason.set(this.seasons()[0] ?? '');
  }

  changeLeague(leagueId: string): void {
    this.selectedLeagueId.set(leagueId);
    this.setLatestSeason();
  }

  loadAuctions(): void {
    this.loading.set(true);
    this.error.set('');

    this.auctionService.getAuctions().subscribe({
      next: (auctions) => {
        this.auctions.set(auctions);
        this.loading.set(false);
      },
      error: () => {
        this.error.set(
          'Could not load auctions. Check that your backend is running.',
        );
        this.loading.set(false);
      },
    });
  }

  createAuction(): void {
    if (this.saving()) return;
    const trimmedName = this.name.trim();

    if (trimmedName.length < 3 || trimmedName.length > 40) {
      this.error.set('Auction name must contain 3–40 characters.');
      return;
    }

    if (this.mode === 'EXISTING_LEAGUE') {
      if (!this.selectedLeagueId()) {
        this.error.set('Please select a league.');
        return;
      }

      if (!this.selectedSeason()) {
        this.error.set('Please select a season.');
        return;
      }
    }

    this.saving.set(true);
    this.error.set('');
    this.message.set('');

    if (this.mode === 'EXISTING_LEAGUE') {
      if (this.auctionFormat === 'FRESH_SQUAD') {
        if (this.visibility !== 'PRIVATE') {
          this.saving.set(false);
          this.error.set('Fresh Squad drafts must be private.');
          return;
        }

        this.freshSquadApi.createDraft({
          name: trimmedName,
          leagueId: this.selectedLeagueId(),
          season: this.selectedSeason(),
        }).subscribe({
          next: (result) => {
            this.name = '';
            this.saving.set(false);
            void this.router.navigate([
              '/auctions', result.auction.id, 'fresh-squad',
            ]);
          },
          error: () => {
            this.saving.set(false);
            this.error.set(
              'Unable to create Fresh Squad draft. A verified rulebook and player dataset are required.',
            );
          },
        });

        return;
      }

      if (this.auctionFormat === 'OFFICIAL_RETENTION') {
        if (this.visibility !== 'PRIVATE') {
          this.saving.set(false);
          this.error.set('Official Retention drafts must be private.');
          return;
        }

        this.officialRetentionApi.createDraft({
          name: trimmedName,
          leagueId: this.selectedLeagueId(),
          season: this.selectedSeason(),
        }).subscribe({
          next: (result) => {
            this.name = '';
            this.saving.set(false);
            void this.router.navigate([
              '/auctions', result.auctionId, 'official-retention',
            ]);
          },
          error: () => {
            this.saving.set(false);
            this.error.set(
              'Unable to create Official Retention draft. A verified rulebook and official-retention-ready player dataset are required.',
            );
          },
        });

        return;
      }

      if (this.auctionFormat === 'CUSTOM_RETENTION') {
        if (this.visibility !== 'PRIVATE') {
          this.saving.set(false);
          this.error.set('Custom Retention drafts must be private.');
          return;
        }

        this.existingLeagueRetentionApi.createDraft({
          name: trimmedName,
          leagueId: this.selectedLeagueId(),
          season: this.selectedSeason(),
        }).subscribe({
          next: (result) => {
            this.name = '';
            this.saving.set(false);
            void this.router.navigate([
              '/auctions', result.auctionId, 'existing-league-custom-retention',
            ]);
          },
          error: () => {
            this.saving.set(false);
            this.error.set(
              'Unable to create Existing League Custom Retention draft. A verified rulebook and player dataset are required.',
            );
          },
        });

        return;
      }

      this.saving.set(false);
      this.error.set('This auction format is not available yet.');
      return;
    }

    if (this.mode === 'CUSTOM') {
      this.saving.set(false);
      void this.router.navigate(['/auctions', 'custom-retention', 'new'], {
        queryParams: {
          name: trimmedName,
          visibility: this.visibility,
        },
      });
      return;
    }

    const request: CreateAuctionRequest = {
      name: trimmedName,
      mode: this.mode,
      visibility: this.visibility,

    };

    this.auctionService.createAuction(request).subscribe({
      next: (auction) => {
        this.auctions.update((items) => [auction, ...items]);
        this.name = '';
        this.saving.set(false);

        this.router.navigate(
          request.mode === 'EXISTING_LEAGUE'
            ? ['/auctions', auction.id, 'league']
            : ['/auctions', auction.id]
        );
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.error.set(
          err.error?.message ||
            'Could not create auction. Please try again.',
        );
      },
    });
  }
}

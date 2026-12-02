import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { KeyValuePipe } from '@angular/common';
import { PlayerService, Player, PlayerSeasonStats } from '../../services/player';

@Component({
  selector: 'app-player-stats',
  standalone: true,
  imports: [KeyValuePipe],
  templateUrl: './player-stats.html',
  styleUrl: './player-stats.css',
})
export class PlayerStats implements OnInit {
  private readonly playerService = inject(PlayerService);

  players = signal<Player[]>([]);
  selectedPlayerId = signal('');
  playerSearch = signal('');
  searchOpen = signal(false);

  filteredPlayers = computed(() => {
    const query = this.playerSearch().trim().toLowerCase();

    return this.players()
      .filter(player => player.name.toLowerCase().includes(query))
      .slice(0, 12);
  });

  searchPlayer(value: string): void {
    this.playerSearch.set(value);
    this.selectedPlayerId.set('');
    this.stats.set(null);
    this.error.set('');
    this.searchOpen.set(true);
  }

  selectPlayer(player: Player): void {
    this.selectedPlayerId.set(player.id);
    this.playerSearch.set(player.name);
    this.searchOpen.set(false);
    this.loadStats();
  }

  formatRole(role: string): string {
    return role.toLowerCase()
      .replaceAll('_', ' ')
      .replace(/\b\w/g, letter => letter.toUpperCase());
  }

  season = signal('2026');

  stats = signal<PlayerSeasonStats | null>(null);
  loading = signal(false);
  playersLoading = signal(true);
  error = signal('');

  ngOnInit(): void {
    this.playerService.getPlayers().subscribe({
      next: (result) => {
        this.players.set(result);
        this.playersLoading.set(false);


      },
      error: () => {
        this.error.set('Could not load players. Check your backend.');
        this.playersLoading.set(false);
      },
    });
  }

  loadStats(): void {
    const playerId = this.selectedPlayerId();

    if (!playerId) {
      return;
    }

    this.loading.set(true);
    this.error.set('');
    this.stats.set(null);

    this.playerService.getSeasonStats(playerId, this.season()).subscribe({
      next: (result) => {
        this.stats.set(result);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('Could not load player statistics.');
        this.loading.set(false);
      },
    });
  }

  statLabels: Record<string, string> = {
    matches: 'Matches',
    runs: 'Runs',
    ballsFaced: 'Balls Faced',
    dismissals: 'Dismissals',
    highestScore: 'Highest Score',
    battingAverage: 'Batting Average',
    battingStrikeRate: 'Batting Strike Rate',
    strikeRate: 'Batting Strike Rate',
    wickets: 'Wickets',
    ballsBowled: 'Balls Bowled',
    runsConceded: 'Runs Conceded',
    bowlingAverage: 'Bowling Average',
    economy: 'Economy',
    bowlingStrikeRate: 'Bowling Strike Rate',
    bestBowlingWickets: 'Best Bowling Wickets',
    bestBowlingRuns: 'Best Bowling Runs',
    catches: 'Catches',
    stumpings: 'Stumpings',
  };

  getStatsLabel(player: PlayerSeasonStats): string {
    if (!player.sourceType || player.displayStatus === 'N/A') {
      return 'N/A';
    }

    const labels = {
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

    const source = labels[player.sourceType];
    return source + (player.careerComplete ? ' CAREER' : ' RECORDS');
  }


}
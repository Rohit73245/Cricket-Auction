import { getTeamIdentity } from '../../data/team-identity';
import { Component, Signal, computed, inject, signal } from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';

import { Auction, AuctionTeam } from '../../services/auction';
import { AuctionResult } from '../../utils/auction-results';
import { formatAuctionPrice } from '../../utils/auction-price';

import {
  SquadRole,
  SQUAD_ROLES,
  getTeamSquad,
  filterSquad,
  getSquadComposition,
  getOverseasCount,
} from '../../utils/auction-squad';

export interface TeamSquadDialogData {
  teamId: string;
  teams: Signal<AuctionTeam[]>;
  results: Signal<AuctionResult[]>;
  auction: Signal<Auction | null>;
  secondsRemaining: Signal<number>;
  hasLivePlayer: Signal<boolean>;
  connected: Signal<boolean>;
}

@Component({
  selector: 'app-team-squad-dialog',
  templateUrl: './team-squad-dialog.html',
  styleUrl: './team-squad-dialog.css',
})
export class TeamSquadDialog {
  readonly data = inject<TeamSquadDialogData>(DIALOG_DATA);
  private readonly dialogRef = inject(DialogRef);

  readonly selectedRole = signal<SquadRole>('ALL');

  readonly team = computed(() =>
    this.data.teams().find(team => team.id === this.data.teamId) ?? null
  );

  readonly teamIdentity = computed(() => {
    const team = this.team();
    const auction = this.data.auction();

    if (!team) return null;

    if (
      auction?.mode === 'EXISTING_LEAGUE' &&
      auction.leagueId &&
      auction.season
    ) {
      const identity = getTeamIdentity(
        auction.leagueId,
        auction.season,
        team.teamCode
      );

      return {
        ...identity,
        name: identity.name === team.teamCode
          ? team.teamName
          : identity.name,
      };
    }

    return {
      name: team.teamName,
      short: team.teamCode,
      color: '#64748b',
      logo: null,
    };
  });

  readonly squad = computed(() =>
    getTeamSquad(this.data.results(), this.data.teamId)
  );

  readonly filteredSquad = computed(() =>
    filterSquad(this.squad(), this.selectedRole())
  );

  readonly composition = computed(() =>
    getSquadComposition(this.squad())
  );

  readonly rules = computed(() =>
    this.data.auction()?.leagueRules ?? null
  );

  readonly overseasCount = computed(() =>
    getOverseasCount(
      this.squad(),
      this.data.auction()?.mode === 'EXISTING_LEAGUE'
        ? this.data.auction()?.leagueId
        : null,
    )
  );

  readonly totalSpent = computed(() => {
    const team = this.team();
    if (!team) return null;

    const total = Number(team.totalPurse);
    const remaining = Number(team.remainingPurse);

    return Number.isFinite(total) &&
      Number.isFinite(remaining) &&
      total >= remaining &&
      remaining >= 0
      ? total - remaining
      : null;
  });

  readonly squadSizeLabel = computed(() => {
    const count = this.squad().length;
    const maximum = this.rules()?.maximumSquadSize;

    return maximum == null ? `${count}` : `${count}/${maximum}`;
  });

  readonly overseasLabel = computed(() => {
    const count = this.overseasCount();
    const maximum = this.rules()?.maximumOverseasPlayers;

    if (count === null) return 'N/A';

    return maximum == null ? `${count}` : `${count}/${maximum}`;
  });

  readonly filterLabel = computed(() =>
    this.selectedRole() === 'ALL'
      ? 'Full Squad'
      : SQUAD_ROLES.find(role =>
          role.value === this.selectedRole()
        )?.label ?? 'Full Squad'
  );

  selectRole(role: SquadRole): void {
    this.selectedRole.update(current =>
      current === role ? 'ALL' : role
    );
  }

  showAll(): void {
    this.selectedRole.set('ALL');
  }

  roleLabel(role: string): string {
    switch (role) {
      case 'BATTER': return 'Batter';
      case 'BOWLER': return 'Bowler';
      case 'ALL_ROUNDER': return 'All-rounder';
      case 'WICKET_KEEPER': return 'Wicketkeeper';
      default: return role || 'N/A';
    }
  }

  format(amount: number | string | null): string {
    return amount === null
      ? 'N/A'
      : formatAuctionPrice(amount, this.rules()?.currency);
  }

  close(): void {
    this.dialogRef.close();
  }
}

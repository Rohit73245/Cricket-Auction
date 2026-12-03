import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TeamSquadDialog } from './team-squad-dialog';
import { Auction, AuctionTeam } from '../../services/auction';
import { AuctionResult } from '../../utils/auction-results';

describe('TeamSquadDialog', () => {
  let fixture: ComponentFixture<TeamSquadDialog>;
  let component: TeamSquadDialog;

  const team: AuctionTeam = {
    id: 'mi',
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    totalPurse: 1250000000,
    remainingPurse: 1243500000,
  };

  const teams = signal<AuctionTeam[]>([]);
  const results = signal<AuctionResult[]>([]);
  const connected = signal(true);
  const secondsRemaining = signal(30);
  const hasLivePlayer = signal(false);
  const close = vi.fn();

  const auction = signal<Auction | null>({
    id: 'auction-1',
    name: 'IPL Test',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    createdAt: '',
    updatedAt: '',
    leagueRules: {
      id: 'rules-1',
      leagueId: 'IPL',
      rulesSourceSeason: '2026',
      currency: 'INR',
      teamPurse: 1250000000,
      minimumSquadSize: 18,
      maximumSquadSize: 25,
      maximumOverseasPlayers: 8,
      maximumOverseasInXI: 4,
      minimumLocalPlayers: null,
      minimumUnder22Players: null,
      rulesSource: null,
      verified: true,
    },
  });

  function purchased(
    id: string,
    role: string,
    nationality: string,
    price: number,
  ): AuctionResult {
    return {
      id,
      status: 'SOLD',
      queueOrder: 1,
      completedAt: '2026-12-03T10:00:00Z',
      basePrice: 3000000,
      soldPrice: price,
      team,
      player: {
        id,
        name: `Player ${id}`,
        role,
        nationality,
        basePrice: 3000000,
      },
    };
  }

  const batter = purchased('1', 'BATTER', 'India', 3000000);
  const bowler = purchased('2', 'BOWLER', 'Australia', 3500000);

  beforeEach(async () => {
    teams.set([team]);
    results.set([batter, bowler]);
    connected.set(true);
    secondsRemaining.set(30);
    hasLivePlayer.set(false);
    close.mockClear();

    await TestBed.configureTestingModule({
      imports: [TeamSquadDialog],
      providers: [
        {
          provide: DIALOG_DATA,
          useValue: {
            teamId: 'mi',
            teams,
            results,
            auction,
            connected,
            secondsRemaining,
            hasLivePlayer,
          },
        },
        {
          provide: DialogRef,
          useValue: { close },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TeamSquadDialog);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('creates the popup', () => {
    expect(component).toBeTruthy();
  });

  it('shows all purchased players initially', () => {
    expect(component.filteredSquad().length).toBe(2);
  });

  it('calculates total spent', () => {
    expect(component.totalSpent()).toBe(6500000);
  });

  it('shows the configured squad limit', () => {
    expect(component.squadSizeLabel()).toBe('2/25');
  });

  it('shows the overseas count and limit', () => {
    expect(component.overseasLabel()).toBe('1/8');
  });

  it('calculates role composition', () => {
    expect(component.composition().map(r => r.count))
      .toEqual([1, 1, 0, 0]);
  });

  it('filters players by clicking a role card', () => {
    const buttons = fixture.nativeElement.querySelectorAll('.role-card');

    buttons[1].click();
    fixture.detectChanges();

    expect(component.selectedRole()).toBe('BOWLER');
    expect(component.filteredSquad()).toEqual([bowler]);
    expect(fixture.nativeElement.querySelectorAll('.squad-player-row').length)
      .toBe(1);
  });

  it('resets filtering when clicking the selected role again', () => {
    component.selectRole('BOWLER');
    component.selectRole('BOWLER');

    expect(component.selectedRole()).toBe('ALL');
    expect(component.filteredSquad().length).toBe(2);
  });

  it('resets filtering using All players', () => {
    component.selectRole('BATTER');
    fixture.detectChanges();

    fixture.nativeElement.querySelector('.all-players-button').click();

    expect(component.selectedRole()).toBe('ALL');
  });

  it('keeps summary information unchanged during filtering', () => {
    component.selectRole('BOWLER');

    expect(component.totalSpent()).toBe(6500000);
    expect(component.squadSizeLabel()).toBe('2/25');
    expect(component.overseasLabel()).toBe('1/8');
  });

  it('shows an empty category message', () => {
    component.selectRole('WICKET_KEEPER');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent)
      .toContain('No players in this category');
  });

  it('shows an empty squad message', () => {
    results.set([]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent)
      .toContain('No players purchased yet');
  });

  it('updates the squad after a new purchase', () => {
    results.update(current => [
      ...current,
      purchased('3', 'ALL_ROUNDER', 'India', 5000000),
    ]);

    fixture.detectChanges();

    expect(component.squadSizeLabel()).toBe('3/25');
    expect(component.composition().map(r => r.count))
      .toEqual([1, 1, 1, 0]);
  });

  it('preserves the selected filter during new purchases', () => {
    component.selectRole('BOWLER');

    results.update(current => [
      ...current,
      purchased('3', 'BOWLER', 'England', 5000000),
    ]);

    expect(component.selectedRole()).toBe('BOWLER');
    expect(component.filteredSquad().length).toBe(2);
    expect(component.overseasLabel()).toBe('2/8');
  });

  it('updates financial information when the team changes', () => {
    teams.set([{ ...team, remainingPurse: 1238500000 }]);

    expect(component.totalSpent()).toBe(11500000);
  });

  it('displays the shared live countdown', () => {
    hasLivePlayer.set(true);
    secondsRemaining.set(18);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.squad-live-status').textContent)
      .toContain('18s');
  });

  it('shows a reconnection warning when disconnected', () => {
    connected.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent)
      .toContain('Reconnecting');
  });

  it('handles an unavailable team', () => {
    teams.set([]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent)
      .toContain('Team unavailable');
  });

  it('closes the popup using the close button', () => {
    fixture.nativeElement.querySelector('.close-icon').click();

    expect(close).toHaveBeenCalledOnce();
  });
});

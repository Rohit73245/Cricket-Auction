import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { RtmDecisionPanel } from './rtm-decision-panel';

describe('RtmDecisionPanel', () => {
  const baseDecision = {
    auctionPlayerId: '22222222-2222-4222-8222-222222222222',
    playerName: 'Test Player',
    phase: 'FORMER_TEAM_EXERCISE' as const,
    revision: 0,
    formerTeamId: '33333333-3333-4333-8333-333333333333',
    formerTeamCode: 'MI',
    formerTeamName: 'Mumbai Indians',
    highestBidderTeamId: '44444444-4444-4444-8444-444444444444',
    highestBidderTeamCode: 'CSK',
    highestBidderTeamName: 'Chennai Super Kings',
    initialPrice: '10000000.00',
    currentPrice: '10000000.00',
    paused: false,
    remainingMs: 12000,
    deadlineAtMs: Date.now() + 12000,
    deadlineAtUtc: new Date(Date.now() + 12000).toISOString(),
    expired: false,
    outcome: null,
    winningTeamId: null,
    settledAtUtc: null,
    canActAsFormerTeam: true,
    canActAsHighestBidder: false,
  };

  it('emits EXERCISE command for former team in window 1', () => {
    const fixture = TestBed.createComponent(RtmDecisionPanel);
    const component = fixture.componentInstance;
    const emitSpy = vi.spyOn(component.command, 'emit');

    component.decision = baseDecision;
    component.ngOnChanges();
    component.exercise();

    expect(emitSpy).toHaveBeenCalledWith({
      auctionPlayerId: baseDecision.auctionPlayerId,
      kind: 'EXERCISE',
      actorTeamId: baseDecision.formerTeamId,
      expectedRevision: 0,
    });
    component.ngOnDestroy();
  });

  it('emits RAISE_PRICE with exact decimal in window 2 and blocks lower values', () => {
    const fixture = TestBed.createComponent(RtmDecisionPanel);
    const component = fixture.componentInstance;
    const emitSpy = vi.spyOn(component.command, 'emit');

    component.decision = {
      ...baseDecision,
      phase: 'HIGHEST_BIDDER_FINAL_PRICE',
      revision: 1,
      canActAsFormerTeam: false,
      canActAsHighestBidder: true,
    };
    component.ngOnChanges();
    component.finalPriceInput.set('9000000.00');
    expect(component.finalPriceValid()).toBe(false);

    component.finalPriceInput.set('12000000.00');
    expect(component.finalPriceValid()).toBe(true);
    component.submitFinalPrice(false);

    expect(emitSpy).toHaveBeenCalledWith({
      auctionPlayerId: baseDecision.auctionPlayerId,
      kind: 'RAISE_PRICE',
      actorTeamId: baseDecision.highestBidderTeamId,
      expectedRevision: 1,
      finalPrice: '12000000.00',
    });
    component.ngOnDestroy();
  });

  it('formats UTC deadline in IST and locks actions while paused', () => {
    const fixture = TestBed.createComponent(RtmDecisionPanel);
    const component = fixture.componentInstance;
    const emitSpy = vi.spyOn(component.command, 'emit');

    component.decision = {
      ...baseDecision,
      paused: true,
      canActAsFormerTeam: false,
    };
    component.ngOnChanges();
    component.exercise();

    expect(component.deadlineIst()).toContain('IST');
    expect(emitSpy).not.toHaveBeenCalled();
    component.ngOnDestroy();
  });
});

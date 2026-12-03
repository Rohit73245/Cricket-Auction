import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { AuctionReview } from './auction-review';
import {
  Auction,
  AuctionPlayer,
  EligiblePlayer,
  AuctionService,
} from '../../services/auction';

describe('AuctionReview start validation', () => {
  const auction: Auction = {
    id: 'test-auction',
    name: 'IPL Test Auction',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    selectedTeams: ['MI', 'CSK'],
    createdAt: '2026-12-02',
    updatedAt: '2026-12-02',
    leagueRules: {
      id: 'test-rules',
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
    bidIncrements: {
      mode: 'FIXED_EXACT',
      tiers: [
        { below: 10000000, increment: 500000 },
        { below: 20000000, increment: 1000000 },
        { below: 100000000, increment: 2000000 },
      ],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 2500000,
      },
    },
  };

  const player = {
    id: 'player-1',
    name: 'Test Player',
    role: 'BATTER',
    nationality: 'India',
    basePrice: 20000000,
  };

  const eligible: EligiblePlayer[] = [{
    id: 'eligible-1',
    playerId: player.id,
    basePrice: 20000000,
    classification: 'CAPPED',
    isCapped: true,
    isRetained: false,
    priceSource: 'OFFICIAL',
    verified: true,
    player,
  }];

  const saved: AuctionPlayer[] = [{
    id: 'auction-player-1',
    status: 'QUEUED',
    queueOrder: 1,
    basePrice: 20000000,
    biddingEndsAt: null,
    completedAt: null,
    soldPrice: null,
    player,
    team: null,
  }];

  function setup(overrides: Partial<Auction> = {}) {
    const service = {
      getAuction: vi.fn().mockReturnValue(
        of({ ...auction, ...overrides })
      ),
      getEligiblePlayers: vi.fn().mockReturnValue(of(eligible)),
      getAuctionPlayers: vi.fn().mockReturnValue(of(saved)),
      startAuction: vi.fn(),
    };

    TestBed.configureTestingModule({
      imports: [AuctionReview],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: { get: () => auction.id },
            },
          },
        },
        { provide: AuctionService, useValue: service },
      ],
    });

    const fixture = TestBed.createComponent(AuctionReview);
    fixture.detectChanges();

    return {
      fixture,
      component: fixture.componentInstance,
      service,
    };
  }

  it('allows a valid fixed-exact configuration', () => {
    expect(setup().component.canStart()).toBe(true);
  });

  it('allows a valid legacy configuration', () => {
    const { component } = setup({
      bidIncrements: {
        tiers: [{ upTo: 10000000, increment: 500000 }],
        aboveLastTier: {
          mode: 'AUCTIONEER_DISCRETION',
          minimumIncrement: 2000000,
        },
      },
    });

    expect(component.canStart()).toBe(true);
  });

  it('disables starting without a bidding snapshot', () => {
    const { component, fixture } = setup({
      bidIncrements: null,
    });

    expect(component.canStart()).toBe(false);
    expect(
      fixture.nativeElement.querySelector('.start-button').disabled
    ).toBe(true);
  });

  it('does not send a start request without a snapshot', () => {
    const { component, service } = setup({
      bidIncrements: null,
    });

    component.startAuction();

    expect(service.startAuction).not.toHaveBeenCalled();
  });

  it('rejects missing verified league rules', () => {
    expect(setup({ leagueRules: null }).component.canStart())
      .toBe(false);
  });

  it('rejects an empty player pool', () => {
    const { component } = setup();
    component.saved.set([]);

    expect(component.canStart()).toBe(false);
  });

  it('rejects fewer than two teams', () => {
    expect(setup({ selectedTeams: ['MI'] }).component.canStart())
      .toBe(false);
  });

  it('displays the missing configuration warning', () => {
    const { fixture } = setup({ bidIncrements: null });

    expect(fixture.nativeElement.textContent)
      .toContain('Bidding configuration is required before starting.');
  });
});

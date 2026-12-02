import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { AuctionDetails } from './auction-details';
import { Auction, AuctionPlayer, AuctionService } from '../../services/auction';
import { AuctionRealtimeService } from '../../services/auction-realtime';
import { PlayerService } from '../../services/player';

describe('AuctionDetails opening bid', () => {
  let component: AuctionDetails;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AuctionDetails],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: {} },
        { provide: AuctionService, useValue: {} },
        { provide: AuctionRealtimeService, useValue: { leaveAuction: () => {} } },
        { provide: PlayerService, useValue: {} },
      ],
    });

    component = TestBed.createComponent(AuctionDetails).componentInstance;

    component.auction.set({
      id: 'test-auction',
      mode: 'EXISTING_LEAGUE',
      status: 'ACTIVE',
      leagueId: 'IPL',
      season: '2026',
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
    } as Auction);
  });

  function setPlayer(masterPrice: number, auctionPrice: number | string) {
    component.livePlayer.set({
      id: 'auction-player',
      status: 'LIVE',
      queueOrder: 1,
      basePrice: auctionPrice,
      biddingEndsAt: null,
      soldPrice: null,
      team: null,
      player: {
        id: 'master-player',
        name: 'Regression Test Player',
        role: 'BATTER',
        nationality: 'India',
        basePrice: masterPrice,
      },
    } as AuctionPlayer);
  }

  function setBid(amount: number | string) {
    component.currentBid.set({
      amount,
      teamId: 'previous-team',
      teamName: 'Previous Team',
    });
  }

  it.each([
    [5000000, 5500000],
    [9500000, 10000000],
    [10000000, 11000000],
    [19000000, 20000000],
    [20000000, 22000000],
    [50000000, 52000000],
    [98000000, 100000000],
    [100000000, 102500000],
    [200000000, 202500000],
    [250000000, 252500000],
  ])('calculates next bid from %i to %i', (current, next) => {
    setPlayer(5000000, 5000000);
    setBid(current);

    expect(component.nextBidAmount()).toBe(next);
  });

  it('supports current bids returned as decimal strings', () => {
    setPlayer(5000000, 5000000);
    setBid('100000000.00');

    expect(component.nextBidAmount()).toBe(102500000);
  });

  it('preserves legacy bidding increments', () => {
    component.auction.update(auction => ({
      ...auction!,
      bidIncrements: {
        tiers: [{ upTo: 20000000, increment: 1000000 }],
        aboveLastTier: {
          mode: 'AUCTIONEER_DISCRETION',
          minimumIncrement: 2000000,
        },
      },
    }));

    setPlayer(5000000, 5000000);
    setBid(20000000);
    expect(component.nextBidAmount()).toBe(21000000);

    setBid(21000000);
    expect(component.nextBidAmount()).toBe(23000000);
  });

  it('uses the snapshot instead of shared league rules', () => {
    component.auction.update(auction => ({
      ...auction!,
      leagueRules: {
        bidIncrements: {
          aboveLastTier: {
            mode: 'AUCTIONEER_DISCRETION',
            minimumIncrement: 2000000,
          },
        },
      } as NonNullable<Auction['leagueRules']>,
    }));

    setPlayer(5000000, 5000000);
    setBid(100000000);

    expect(component.nextBidAmount()).toBe(102500000);
  });

  it('returns null when the bidding snapshot is missing', () => {
    component.auction.update(auction => ({
      ...auction!,
      bidIncrements: null,
    }));

    setPlayer(5000000, 5000000);

    expect(component.nextBidAmount()).toBeNull();

    setBid(100000000);
    expect(component.nextBidAmount()).toBeNull();
  });

  it('returns null when no player is live', () => {
    expect(component.nextBidAmount()).toBeNull();
  });

  it('uses the higher auction-specific price', () => {
    setPlayer(5000000, 20000000);
    expect(component.nextBidAmount()).toBe(20000000);
  });

  it('uses the lower auction-specific price', () => {
    setPlayer(20000000, 5000000);
    expect(component.nextBidAmount()).toBe(5000000);
  });

  it('supports decimal prices returned as strings', () => {
    setPlayer(5000000, '20000000.00');
    expect(component.nextBidAmount()).toBe(20000000);
  });

  it('updates the opening bid when the live player changes', () => {
    setPlayer(5000000, 20000000);
    expect(component.nextBidAmount()).toBe(20000000);

    setPlayer(20000000, 5000000);
    expect(component.nextBidAmount()).toBe(5000000);
  });

  it('returns null after the live player is removed', () => {
    setPlayer(5000000, 20000000);
    component.livePlayer.set(null);
    expect(component.nextBidAmount()).toBeNull();
  });
});

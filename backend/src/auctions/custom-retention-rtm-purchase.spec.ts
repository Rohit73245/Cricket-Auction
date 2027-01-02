import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  validateCustomRetentionRtmPurchaseTransaction,
  type VerifiedRtmPurchaseContext,
  type RtmPurchaseInput,
} from './custom-retention-rtm-purchase.js';

import {
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

const decimal = (value: string) => new Prisma.Decimal(value);

function fixture() {
  const auctionId = 'auction-1';
  const former = 'former-team';
  const bidder = 'highest-bidder';

  const rules = normalizeSharedAuctionRules({
    currency: 'INR',
    teamPurse: '1250000000.00',
    minimumSquadSize: 18,
    maximumSquadSize: 25,
    maximumOverseasPlayers: 8,
    bidIncrements: {
      mode: 'FIXED_EXACT',
      source: 'SYNTHETIC',
      tiers: [{ below: 10000000, increment: 500000 }],
      aboveLastTier: { mode: 'FIXED', increment: 1000000 },
    },
  });

  const trusted: VerifiedRtmPurchaseContext = {
    auctionId,
    mode: 'EXISTING_LEAGUE',
    rules,
    teams: [
      {
        id: former,
        teamCode: 'FORMER',
        ownerUserId: 'owner-1',
        totalPurse: '1250000000.00',
        retentionDeduction: '20000000.00',
        retentionPurseAdjustment: '5000000.00',
      },
      {
        id: bidder,
        teamCode: 'BIDDER',
        ownerUserId: 'owner-2',
        totalPurse: '1250000000.00',
        retentionDeduction: '0.00',
        retentionPurseAdjustment: '0.00',
      },
    ],
    pool: [
      {
        playerId: 'candidate',
        basePrice: '5000000.00',
        isOverseas: false,
        formerTeamId: former,
      },
      {
        playerId: 'purchased',
        basePrice: '5000000.00',
        isOverseas: true,
        formerTeamId: null,
      },
    ],
    retained: [{
      playerId: 'retained',
      teamId: former,
      salary: '15000000.00',
      purseDeduction: '15000000.00',
      isOverseas: false,
    }],
  };

  const auction = {
    id: auctionId,
    mode: 'EXISTING_LEAGUE',
    format: 'CUSTOM_RETENTION',
    status: 'ACTIVE',
    phase: 'BIDDING',
    configurationLockedAt: new Date(),
    queueFinalizedAt: new Date(),
    currentSetNumber: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
  };

  const team = {
    id: former,
    auctionId,
    teamCode: 'FORMER',
    ownerUserId: 'owner-1',
    retentionInitializedAt: new Date(),
    totalPurse: decimal('1250000000.00'),
    retentionDeduction: decimal('20000000.00'),
    retentionPurseAdjustment: decimal('5000000.00'),
    remainingPurse: decimal('1225000000.00'),
    squadCompletedAt: null as Date | null,
    squadCompletionSource: null,
  };

  const retained = [{
    auctionId,
    playerId: 'retained',
    teamId: former,
    salary: decimal('15000000.00'),
    purseDeduction: decimal('15000000.00'),
    isOverseas: false,
  }];

  const players = [
    {
      id: 'auction-player-1',
      auctionId,
      playerId: 'candidate',
      status: 'LIVE',
      teamId: null as string | null,
      soldPrice: null as Prisma.Decimal | null,
      basePrice: decimal('5000000.00'),
      biddingEndsAt: new Date(Date.now() - 1000),
    },
    {
      id: 'auction-player-2',
      auctionId,
      playerId: 'purchased',
      status: 'SOLD',
      teamId: former,
      soldPrice: decimal('5000000.00'),
      basePrice: decimal('5000000.00'),
      biddingEndsAt: new Date(Date.now() - 10000),
    },
  ];

  const allocations = [
    {
      auctionId,
      playerId: 'candidate',
      allocationType: 'AUCTION_POOL',
    },
    {
      auctionId,
      playerId: 'purchased',
      allocationType: 'AUCTION_POOL',
    },
    {
      auctionId,
      playerId: 'retained',
      allocationType: 'RETAINED',
    },
  ];

  const highestBid = {
    id: 'bid-1',
    teamId: bidder,
    amount: decimal('10000000.00'),
  };

  const mock = {
    $queryRaw: vi.fn(async () => [{ id: auctionId }]),
    auction: {
      findUnique: vi.fn(async () => auction),
    },
    auctionPlayer: {
      findMany: vi.fn(async () => players),
    },
    auctionRetainedPlayer: {
      findMany: vi.fn(async () => retained),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn(async () => allocations),
    },
    auctionTeam: {
      findFirst: vi.fn(async () => team),
    },
    bid: {
      findFirst: vi.fn(async () => highestBid),
    },
  };

  const tx = mock as unknown as Prisma.TransactionClient;

  const input: RtmPurchaseInput = {
    auctionId,
    auctionPlayerId: 'auction-player-1',
    teamId: former,
    amount: '10000000.00',
    acceptedBidId: 'bid-1',
    acceptedBidTeamId: bidder,
    acceptedBidPrice: '10000000.00',
    purpose: 'ACCEPTED_PRICE',
  };

  return {
    tx, mock, trusted, input, auction, team,
    retained, players, allocations, highestBid,
    validate: () =>
      validateCustomRetentionRtmPurchaseTransaction(
        tx, trusted, input,
      ),
  };
}

describe('RTM transactional purchase validation', () => {
  it('reuses shared purchase validation with retained and purchased squads', async () => {
    const f = fixture();

    await expect(f.validate()).resolves.toBe(1000000000n);
    expect(f.mock.$queryRaw).toHaveBeenCalledOnce();
  });

  it('rejects an unavailable auction lock', async () => {
    const f = fixture();
    f.mock.$queryRaw.mockResolvedValueOnce([]);

    await expect(f.validate()).rejects.toThrow(
      'auction lock unavailable',
    );
  });

  it('rejects draft auctions', async () => {
    const f = fixture();
    f.auction.status = 'DRAFT';

    await expect(f.validate()).rejects.toThrow(
      'not in finalized live bidding',
    );
  });

  it('rejects emergency-paused auctions', async () => {
    const f = fixture();
    f.auction.status = 'PAUSED';

    await expect(f.validate()).rejects.toThrow();
  });

  it('rejects an expired-bidding mismatch', async () => {
    const f = fixture();
    f.players[0].biddingEndsAt =
      new Date(Date.now() + 60_000);

    await expect(f.validate()).rejects.toThrow(
      'bidding not expired',
    );
  });

  it('rejects duplicate inventory allocation', async () => {
    const f = fixture();
    f.allocations.push({ ...f.allocations[0] });

    await expect(f.validate()).rejects.toThrow(
      'duplicate or missing inventory identity',
    );
  });

  it('rejects tampered retained salaries', async () => {
    const f = fixture();
    f.retained[0].salary = decimal('10000000.00');

    await expect(f.validate()).rejects.toThrow(
      'invalid persisted retained inventory',
    );
  });

  it('rejects tampered auction base prices', async () => {
    const f = fixture();
    f.players[0].basePrice = decimal('4000000.00');

    await expect(f.validate()).rejects.toThrow(
      'invalid persisted auction inventory',
    );
  });

  it('rejects changed accepted highest bids', async () => {
    const f = fixture();
    f.highestBid.amount = decimal('11000000.00');

    await expect(f.validate()).rejects.toThrow(
      'accepted highest bid changed',
    );
  });

  it('rejects changed ownership', async () => {
    const f = fixture();
    f.team.ownerUserId = 'unverified-owner';

    await expect(f.validate()).rejects.toThrow(
      'invalid verified participating team',
    );
  });

  it('rejects an incorrect remaining purse', async () => {
    const f = fixture();
    f.team.remainingPurse = decimal('1250000000.00');

    await expect(f.validate()).rejects.toThrow(
      'team purse reconciliation failed',
    );
  });

  it('rejects purchases by unrelated teams', async () => {
    const f = fixture();

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, {
          ...f.input,
          teamId: 'third-team',
        },
      ),
    ).rejects.toThrow('team is not part of RTM decision');
  });

  it('rejects active bidding at an invalid price', async () => {
    const f = fixture();

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, {
          ...f.input,
          amount: '9000000.00',
        },
      ),
    ).rejects.toThrow('RTM price below accepted bid');
  });

  it('rejects a price increase requested for the former team', async () => {
    const f = fixture();

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, {
          ...f.input,
          amount: '11000000.00',
          purpose: 'FINAL_PRICE_INCREASE',
        },
      ),
    ).rejects.toThrow('invalid highest-bidder price increase');
  });

  it('rejects a purchase exceeding the team purse', async () => {
    const f = fixture();

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, {
          ...f.input,
          amount: '1240000000.00',
        },
      ),
    ).rejects.toThrow();
  });

  it('rejects RTM purchase by a team declared squad-complete', async () => {
    const f = fixture();
    const completedAt = new Date();
    (f.team as { squadCompletedAt: Date | null; squadCompletionSource: string | null }).squadCompletedAt = completedAt;
    (f.team as { squadCompletedAt: Date | null; squadCompletionSource: string | null }).squadCompletionSource = 'DECLARE';

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, f.input,
      ),
    ).rejects.toThrow('Completed squad cannot acquire further players.');
  });

  it('rejects RTM purchase by a team auto-completed at maximum squad size', async () => {
    const f = fixture();
    const completedAt = new Date();
    (f.team as { squadCompletedAt: Date | null; squadCompletionSource: string | null }).squadCompletedAt = completedAt;
    (f.team as { squadCompletedAt: Date | null; squadCompletionSource: string | null }).squadCompletionSource = 'AUTO_MAXIMUM';

    await expect(
      validateCustomRetentionRtmPurchaseTransaction(
        f.tx, f.trusted, f.input,
      ),
    ).rejects.toThrow('Completed squad cannot acquire further players.');
  });
});

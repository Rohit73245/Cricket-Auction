import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  inspectLiveRtmEligibilityForOrigin,
  reconcileSettledRtmSelections,
  type LoadedLiveRtmOrigin,
} from './custom-retention-rtm-live-authority.js';

import {
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

import type {
  VerifiedRtmPurchaseContext,
} from './custom-retention-rtm-purchase.js';

const digest = 'a'.repeat(64);

const context: VerifiedRtmPurchaseContext = {
  auctionId: 'auction',
  mode: 'EXISTING_LEAGUE',
  rules: {} as ReturnType<typeof normalizeSharedAuctionRules>,
  teams: [
    {
      id: 'former',
      teamCode: 'FORMER',
      ownerUserId: 'owner-1',
      totalPurse: '100.00',
      retentionDeduction: '0.00',
      retentionPurseAdjustment: '0.00',
    },
    {
      id: 'bidder',
      teamCode: 'BIDDER',
      ownerUserId: 'owner-2',
      totalPurse: '100.00',
      retentionDeduction: '0.00',
      retentionPurseAdjustment: '0.00',
    },
  ],
  pool: [{
    playerId: 'player',
    basePrice: '1.00',
    formerTeamId: 'former',
    isOverseas: false,
  }],
  retained: [],
};

const history = {
  auctionId: 'auction',
  auctionPlayerId: 'auction-player',
  originDigest: digest,
  formerTeamId: 'former',
  highestBidderTeamId: 'bidder',
  winningTeamId: 'former',
  phase: 'RESOLVED',
  outcome: 'FORMER_TEAM_MATCHED',
  currentPrice: '10.00',
};

const sale = {
  id: 'auction-player',
  auctionId: 'auction',
  playerId: 'player',
  teamId: 'former',
  status: 'SOLD',
  soldPrice: '10.00',
};

describe('Authoritative settled RTM entitlement history', () => {
  it('counts a verified settled match exactly once', () => {
    expect(reconcileSettledRtmSelections(
      context, digest, [history], [sale],
    )).toEqual([{ playerKey: 'player', teamCode: 'FORMER' }]);
  });

  it.each([
    'FORMER_TEAM_DECLINED',
    'FORMER_TEAM_EXPIRED',
  ])('does not consume an entitlement for %s', outcome => {
    expect(reconcileSettledRtmSelections(
      context,
      digest,
      [{ ...history, outcome, winningTeamId: 'bidder' }],
      [{ ...sale, teamId: 'bidder' }],
    )).toEqual([]);
  });

  it('rejects duplicate settled history', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest, [history, history], [sale],
    )).toThrow();
  });

  it('rejects history from another auction', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest,
      [{ ...history, auctionId: 'other' }],
      [sale],
    )).toThrow();
  });

  it('rejects a substituted origin digest', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest,
      [{ ...history, originDigest: 'b'.repeat(64) }],
      [sale],
    )).toThrow();
  });

  it('rejects an unsettled player', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest, [history],
      [{ ...sale, status: 'LIVE' }],
    )).toThrow();
  });

  it('rejects mismatched financial settlement', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest, [history],
      [{ ...sale, soldPrice: '11.00' }],
    )).toThrow();
  });

  it('rejects replacement of the authoritative former team', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest,
      [{
        ...history,
        formerTeamId: 'bidder',
        highestBidderTeamId: 'former',
        winningTeamId: 'bidder',
      }],
      [{ ...sale, teamId: 'bidder' }],
    )).toThrow();
  });

  it('rejects a substituted winning team', () => {
    expect(() => reconcileSettledRtmSelections(
      context, digest,
      [{ ...history, winningTeamId: 'bidder' }],
      [{ ...sale, teamId: 'bidder' }],
    )).toThrow();
  });
});

describe('Ordinary RTM ineligibility vs corrupted provenance', () => {
  function makeTx(options: {
    formerOwner?: string | null;
    highestTeamId?: string;
    candidatePlayerId?: string;
    omitFormerTeam?: boolean;
  } = {}) {
    const teams = [
      ...(options.omitFormerTeam
        ? []
        : [{
            id: 'former',
            teamCode: 'FORMER',
            ownerUserId:
              options.formerOwner === undefined ? 'owner-1' : options.formerOwner,
            remainingPurse: new Prisma.Decimal('100.00'),
            squadCompletedAt: null,
          }]),
      {
        id: 'bidder',
        teamCode: 'BIDDER',
        ownerUserId: 'owner-2',
        remainingPurse: new Prisma.Decimal('100.00'),
        squadCompletedAt: null,
      },
    ];

    return {
      auctionPlayer: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'auction-player',
          auctionId: 'auction',
          playerId: options.candidatePlayerId ?? 'player',
          status: 'LIVE',
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      bid: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'bid-1',
          teamId: options.highestTeamId ?? 'bidder',
          amount: new Prisma.Decimal('10.00'),
        }),
      },
      auctionTeam: { findMany: vi.fn().mockResolvedValue(teams) },
      auctionRetainedPlayer: { findMany: vi.fn().mockResolvedValue([]) },
      auctionCustomRetentionRtmDecision: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Prisma.TransactionClient;
  }

  function makeLoaded(overrides: {
    rtmEnabled?: boolean;
    formerTeamId?: string | null;
    mode?: 'CUSTOM' | 'EXISTING_LEAGUE';
  } = {}): LoadedLiveRtmOrigin {
    const mode = overrides.mode ?? 'CUSTOM';
    return {
      auctionId: 'auction',
      originDigest: digest,
      slots: {
        rules:
          mode === 'CUSTOM'
            ? {
                mode: 'CUSTOM',
                maximumSquadSize: 25,
                maximumRetentionSlots: 4,
                rtmEnabled: overrides.rtmEnabled ?? true,
              }
            : {
                mode: 'EXISTING_LEAGUE',
                maximumSquadSize: 25,
              },
        teamCodes: ['FORMER', 'BIDDER'],
        previousPlayers: [{
          playerKey: 'player',
          previousTeamCode: 'FORMER',
          classification: 'CAPPED',
        }],
        retentions: [],
      },
      purchaseContext: {
        ...context,
        mode,
        pool: [{
          playerId: 'player',
          basePrice: '1.00',
          isOverseas: false,
          formerTeamId:
            overrides.formerTeamId === undefined
              ? 'former'
              : overrides.formerTeamId,
        }],
      },
    };
  }

  it('returns RTM_DISABLED cleanly when CUSTOM RTM is disabled', async () => {
    const result = await inspectLiveRtmEligibilityForOrigin(
      makeTx(),
      makeLoaded({ rtmEnabled: false }),
      'auction-player',
    );
    expect(result).toEqual({
      eligibility: { eligible: false, reason: 'RTM_DISABLED' },
      opening: null,
    });
  });

  it('returns PLAYER_NOT_ELIGIBLE for nonparticipating/removed former team player', async () => {
    const result = await inspectLiveRtmEligibilityForOrigin(
      makeTx(),
      makeLoaded({ formerTeamId: null }),
      'auction-player',
    );
    expect(result).toEqual({
      eligibility: { eligible: false, reason: 'PLAYER_NOT_ELIGIBLE' },
      opening: null,
    });
  });

  it('returns TEAM_WITHOUT_OWNER for ownerless former team', async () => {
    const result = await inspectLiveRtmEligibilityForOrigin(
      makeTx({ formerOwner: null }),
      makeLoaded(),
      'auction-player',
    );
    expect(result).toEqual({
      eligibility: { eligible: false, reason: 'TEAM_WITHOUT_OWNER' },
      opening: null,
    });
  });

  it('returns FORMER_TEAM_ALREADY_LEADING when former team holds highest bid', async () => {
    const result = await inspectLiveRtmEligibilityForOrigin(
      makeTx({ highestTeamId: 'former' }),
      makeLoaded(),
      'auction-player',
    );
    expect(result).toEqual({
      eligibility: { eligible: false, reason: 'FORMER_TEAM_ALREADY_LEADING' },
      opening: null,
    });
  });

  it('fails closed when candidate is missing from pool provenance', async () => {
    await expect(
      inspectLiveRtmEligibilityForOrigin(
        makeTx({ candidatePlayerId: 'unknown-player' }),
        makeLoaded(),
        'auction-player',
      ),
    ).rejects.toThrow(/corrupted live candidate/);
  });

  it('fails closed when non-null formerTeamId does not exist in auction teams', async () => {
    await expect(
      inspectLiveRtmEligibilityForOrigin(
        makeTx({ omitFormerTeam: true }),
        makeLoaded({ formerTeamId: 'former' }),
        'auction-player',
      ),
    ).rejects.toThrow(/corrupted former-team provenance/);
  });
});

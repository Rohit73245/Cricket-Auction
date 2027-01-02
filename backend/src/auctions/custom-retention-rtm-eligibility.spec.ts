import { describe, expect, it } from 'vitest';

import {
  evaluateCustomRetentionRtmEligibility as evaluate,
  type CustomRetentionRtmEligibilityInput,
} from './custom-retention-rtm-eligibility.js';

type Input = CustomRetentionRtmEligibilityInput;

function fixture(): Input {
  return {
    auctionId: 'auction-a',
    format: 'CUSTOM_RETENTION',
    slots: {
      rules: {
        mode: 'CUSTOM',
        maximumSquadSize: 25,
        maximumRetentionSlots: 6,
        rtmEnabled: true,
      },
      teamCodes: ['A', 'B'],
      previousPlayers: [
        { playerKey: 'p1', previousTeamCode: 'A' },
        { playerKey: 'p2', previousTeamCode: 'A' },
        { playerKey: 'p3', previousTeamCode: 'A' },
        { playerKey: 'p4', previousTeamCode: 'A' },
        { playerKey: 'p5', previousTeamCode: 'A' },
        { playerKey: 'p6', previousTeamCode: 'A' },
        { playerKey: 'p7', previousTeamCode: 'A' },
      ],
      retentions: [
        { playerKey: 'p1', teamCode: 'A' },
      ],
    },
    successfulRtmSelections: [],
    player: {
      auctionId: 'auction-a',
      playerKey: 'p2',
      rtmEligibleFormerTeamCode: 'A',
      disposition: 'AUCTION_POOL',
    },
    formerTeam: {
      auctionId: 'auction-a',
      teamCode: 'A',
      ownerUserId: 'owner-a',
      remainingPurse: '100000000.00',
      squadSize: 1,
      squadCompleted: false,
    },
    highestBidTeam: {
      auctionId: 'auction-a',
      teamCode: 'B',
    },
    matchPrice: '10000000.00',
    sharedPurchaseEligible: true,
  };
}

describe('Custom retention RTM eligibility', () => {
  it('reuses initial retention entitlement', () => {
    expect(evaluate(fixture())).toMatchObject({
      eligible: true,
      remainingEntitlementBefore: 5,
      remainingEntitlementAfterMatch: 4,
    });
  });

  it('counts a previous successful RTM against the same slots', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      successfulRtmSelections: [
        { playerKey: 'p3', teamCode: 'A' },
      ],
      formerTeam: { ...f.formerTeam, squadSize: 2 },
    })).toMatchObject({
      eligible: true,
      remainingEntitlementBefore: 4,
      remainingEntitlementAfterMatch: 3,
    });
  });

  it.each(['FRESH_SQUAD', 'OFFICIAL_RETENTION'] as const)(
    'does not enable RTM in %s',
    format => {
      expect(evaluate({
        ...fixture(),
        format,
      })).toEqual({
        eligible: false,
        reason: 'FORMAT_NOT_SUPPORTED',
      });
    },
  );

  it('rejects disabled host RTM', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      slots: {
        ...f.slots,
        rules: {
          mode: 'CUSTOM',
          maximumSquadSize: 25,
          maximumRetentionSlots: 6,
          rtmEnabled: false,
        },
      },
    })).toMatchObject({ reason: 'RTM_DISABLED' });
  });

  it('rejects another auction player', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      player: { ...f.player, auctionId: 'auction-b' },
    })).toMatchObject({ reason: 'AUCTION_MISMATCH' });
  });

  it('rejects another auction former team', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: { ...f.formerTeam, auctionId: 'auction-b' },
    })).toMatchObject({ reason: 'AUCTION_MISMATCH' });
  });

  it('rejects another auction leading team', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      highestBidTeam: {
        ...f.highestBidTeam,
        auctionId: 'auction-b',
      },
    })).toMatchObject({ reason: 'AUCTION_MISMATCH' });
  });

  it('rejects a player without an eligible former team', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      player: {
        ...f.player,
        rtmEligibleFormerTeamCode: null,
      },
    })).toMatchObject({ reason: 'PLAYER_NOT_ELIGIBLE' });
  });

  it('rejects a mismatched former team', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: { ...f.formerTeam, teamCode: 'B' },
    })).toMatchObject({ reason: 'FORMER_TEAM_MISMATCH' });
  });

  it('rejects a retained player', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      player: { ...f.player, disposition: 'RETAINED' },
    })).toMatchObject({ reason: 'PLAYER_NOT_ELIGIBLE' });
  });

  it('rejects an ownerless former team', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: { ...f.formerTeam, ownerUserId: null },
    })).toMatchObject({ reason: 'TEAM_WITHOUT_OWNER' });
  });

  it('does not consume RTM when the former team is leading', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      highestBidTeam: { ...f.highestBidTeam, teamCode: 'A' },
    })).toMatchObject({ reason: 'FORMER_TEAM_ALREADY_LEADING' });
  });

  it('rejects a previously settled RTM player', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      successfulRtmSelections: [
        { playerKey: 'p2', teamCode: 'A' },
      ],
      formerTeam: { ...f.formerTeam, squadSize: 2 },
    })).toMatchObject({ reason: 'ALREADY_ACQUIRED' });
  });

  it('rejects exhausted combined slots', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      player: { ...f.player, playerKey: 'p7' },
      successfulRtmSelections:
        ['p2', 'p3', 'p4', 'p5', 'p6'].map(
          playerKey => ({ playerKey, teamCode: 'A' }),
        ),
      formerTeam: { ...f.formerTeam, squadSize: 6 },
    })).toMatchObject({ reason: 'NO_RTM_ENTITLEMENT' });
  });

  it('rejects a completed squad', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: { ...f.formerTeam, squadCompleted: true },
    })).toMatchObject({ reason: 'SQUAD_COMPLETE' });
  });

  it('rejects a squad at maximum capacity', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: { ...f.formerTeam, squadSize: 25 },
    })).toMatchObject({ reason: 'SQUAD_CAPACITY' });
  });

  it('rejects insufficient remaining purse', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      formerTeam: {
        ...f.formerTeam,
        remainingPurse: '9999999.99',
      },
    })).toMatchObject({ reason: 'INSUFFICIENT_PURSE' });
  });

  it('preserves shared purchase restrictions', () => {
    expect(evaluate({
      ...fixture(),
      sharedPurchaseEligible: false,
    })).toMatchObject({ reason: 'SHARED_PURCHASE_RESTRICTION' });
  });

  it('accepts an exact affordable amount', () => {
    const f = fixture();

    expect(evaluate({
      ...f,
      matchPrice: f.formerTeam.remainingPurse,
    })).toMatchObject({ eligible: true });
  });

  it('rejects malformed exact money', () => {
    expect(() => evaluate({
      ...fixture(),
      matchPrice: '1.001',
    })).toThrow();
  });

  it('rejects invalid stored duplicate acquisitions', () => {
    expect(() => evaluate({
      ...fixture(),
      successfulRtmSelections: [
        { playerKey: 'p1', teamCode: 'A' },
      ],
    })).toThrow();
  });

  it('enforces the existing-league capped limit', () => {
    const f = fixture();

    const league: Input = {
      ...f,
      slots: {
        rules: {
          mode: 'EXISTING_LEAGUE',
          maximumSquadSize: 25,
        },
        teamCodes: ['A', 'B'],
        previousPlayers: [
          ...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(
            playerKey => ({
              playerKey,
              previousTeamCode: 'A',
              classification: 'CAPPED' as const,
            }),
          ),
          {
            playerKey: 'p7',
            previousTeamCode: 'A',
            classification: 'INDIAN_UNCAPPED',
          },
        ],
        retentions: ['p1', 'p2', 'p3', 'p4', 'p5'].map(
          playerKey => ({ playerKey, teamCode: 'A' }),
        ),
      },
      formerTeam: { ...f.formerTeam, squadSize: 5 },
      player: { ...f.player, playerKey: 'p6' },
    };

    expect(evaluate(league)).toMatchObject({
      reason: 'SLOT_OR_CLASSIFICATION_LIMIT',
    });

    expect(evaluate({
      ...league,
      player: { ...league.player, playerKey: 'p7' },
    })).toMatchObject({
      eligible: true,
      remainingEntitlementBefore: 1,
      remainingEntitlementAfterMatch: 0,
    });
  });
});

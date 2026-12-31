import { describe, expect, it } from 'vitest';

import {
  validateFreshSquadReauctionSettlement,
} from './fresh-squad-reauction-settlement.policy.js';

type State = Parameters<
  typeof validateFreshSquadReauctionSettlement
>[0];

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture() {
  const input = {
    auctionId: id(1),
    roundId: id(2),
    attemptId: id(3),
    now: new Date(40000),
  };

  const live = {
    auctionId: id(1),
    roundId: id(2),
    liveAttemptId: id(3),
    auctionPlayerId: id(4),
    expired: true,
    leadingTeamId: id(5) as string | null,
    highestBid: '150.00' as string | null,
    queue: {
      basePrice: '100.00',
      biddingEndsAtMs: 35000,
    },
    bids: {
      leadingBidId: id(7) as string | null,
      leadingTeamId: id(5) as string | null,
      highestBid: '150.00' as string | null,
      highestBidMinor: 15000n as bigint | null,
      validBidCount: 1,
    },
  };

  const team = {
    teamId: id(5),
    completed: false,
    remainingPurse: '1000.00',
    currentSquadSize: 0,
    currentOverseasPlayers: 0,
  };

  const candidate = {
    auctionPlayerId: id(4),
    basePrice: '100.00',
    isOverseas: false,
  };

  const raw = {
    auctionId: id(1),
    activeState: live,
    rules: {
      currency: 'INR',
      teamPurse: 100000n,
      minimumSquadSize: 2,
      maximumSquadSize: 4,
      maximumOverseasPlayers: 1,
    },
    minimumPlayerPrice: '100.00',
    trustedTeams: [team],
    verifiedCandidates: [candidate],
  };

  const settle = () =>
    validateFreshSquadReauctionSettlement(
      raw as unknown as State,
      input,
    );

  return { input, live, team, candidate, raw, settle };
}

describe('verified reauction settlement', () => {
  it('plans an exact SOLD purse deduction', () => {
    const f = fixture();

    expect(f.settle()).toMatchObject({
      status: 'SOLD',
      teamId: id(5),
      soldPrice: '150.00',
      winningBidId: id(7),
      remainingPurseBefore: '1000.00',
      remainingPurseAfter: '850.00',
    });
  });

  it('plans UNSOLD without purse deduction', () => {
    const f = fixture();

    f.live.leadingTeamId = null;
    f.live.highestBid = null;
    f.live.bids.leadingBidId = null;
    f.live.bids.leadingTeamId = null;
    f.live.bids.highestBid = null;
    f.live.bids.highestBidMinor = null;
    f.live.bids.validBidCount = 0;

    expect(f.settle()).toMatchObject({
      status: 'UNSOLD',
      teamId: null,
      soldPrice: null,
      remainingPurseAfter: null,
    });
  });

  it('rejects a foreign auction', () => {
    const f = fixture();
    f.input.auctionId = id(99);
    expect(f.settle).toThrow();
  });

  it('rejects a foreign round', () => {
    const f = fixture();
    f.input.roundId = id(99);
    expect(f.settle).toThrow();
  });

  it('rejects a foreign attempt', () => {
    const f = fixture();
    f.input.attemptId = id(99);
    expect(f.settle).toThrow();
  });

  it('rejects malformed identity', () => {
    const f = fixture();
    f.input.attemptId = 'invalid';
    expect(f.settle).toThrow();
  });

  it('rejects settlement before the deadline', () => {
    const f = fixture();
    f.input.now = new Date(34999);
    expect(f.settle).toThrow();
  });

  it('rejects a non-expired snapshot', () => {
    const f = fixture();
    f.live.expired = false;
    expect(f.settle).toThrow();
  });

  it('rejects an invalid settlement timestamp', () => {
    const f = fixture();
    f.input.now = new Date(NaN);
    expect(f.settle).toThrow();
  });

  it('rejects an unavailable candidate', () => {
    const f = fixture();
    f.raw.verifiedCandidates = [];
    expect(f.settle).toThrow();
  });

  it('rejects a duplicate candidate', () => {
    const f = fixture();
    f.raw.verifiedCandidates.push(f.candidate);
    expect(f.settle).toThrow();
  });

  it('rejects a changed base price', () => {
    const f = fixture();
    f.candidate.basePrice = '110.00';
    expect(f.settle).toThrow();
  });

  it('rejects a completed winning team', () => {
    const f = fixture();
    f.team.completed = true;
    expect(f.settle).toThrow();
  });

  it('rejects an unavailable winning team', () => {
    const f = fixture();
    f.raw.trustedTeams = [];
    expect(f.settle).toThrow();
  });

  it('rejects insufficient purse', () => {
    const f = fixture();
    f.team.remainingPurse = '100.00';
    expect(f.settle).toThrow();
  });

  it('rejects a missing winning bid identity', () => {
    const f = fixture();
    f.live.bids.leadingBidId = null;
    expect(f.settle).toThrow();
  });

  it('rejects inconsistent winning amounts', () => {
    const f = fixture();
    f.live.bids.highestBidMinor = 16000n;
    expect(f.settle).toThrow();
  });

  it('rejects a purchase exceeding the overseas limit', () => {
    const f = fixture();
    f.team.currentSquadSize = 1;
    f.team.currentOverseasPlayers = 1;
    f.candidate.isOverseas = true;
    expect(f.settle).toThrow();
  });

  it('rejects a purchase exceeding squad capacity', () => {
    const f = fixture();
    f.team.currentSquadSize = 4;
    expect(f.settle).toThrow();
  });

  it('does not mutate the verified team purse', () => {
    const f = fixture();
    f.settle();
    expect(f.team.remainingPurse).toBe('1000.00');
  });
});

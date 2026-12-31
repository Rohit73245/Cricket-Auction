import { describe, expect, it } from 'vitest';

import {
  planVerifiedReauctionSquadDeclaration,
} from './fresh-squad-reauction-completion.policy.js';

type State = Parameters<
  typeof planVerifiedReauctionSquadDeclaration
>[0];

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const auctionId = id(100);
const teamId = id(10);

function fixture() {
  const raw = {
    auctionId,
    totalTeamCount: 2,
    completedTeamCount: 0,
    rules: {
      minimumSquadSize: 2,
      maximumSquadSize: 4,
      maximumOverseasPlayers: 2,
    },
    activeState: null as null | {
      auctionId: string;
      roundId: string;
      liveAttemptId: string;
      auctionPlayerId: string;
      expired: boolean;
      leadingTeamId: string | null;
      highestBid: string | null;
    },
    trustedTeams: [
      {
        teamId,
        completed: false,
        currentSquadSize: 2,
        currentOverseasPlayers: 1,
        remainingPurse: '500.00',
      },
      {
        teamId: id(11),
        completed: false,
        currentSquadSize: 2,
        currentOverseasPlayers: 0,
        remainingPurse: '600.00',
      },
    ],
  };

  function active(leader: string | null) {
    raw.activeState = {
      auctionId,
      roundId: id(50),
      liveAttemptId: id(51),
      auctionPlayerId: id(52),
      expired: false,
      leadingTeamId: leader,
      highestBid: leader === null ? null : '100.00',
    };
  }

  const read = (requestedTeam = teamId) =>
    planVerifiedReauctionSquadDeclaration(
      raw as unknown as State,
      { auctionId, teamId: requestedTeam },
    );

  return { raw, active, read };
}

describe('Verified reauction squad declaration', () => {
  it('accepts a reconstructed minimum-size squad', () => {
    const f = fixture();
    expect(f.read()).toMatchObject({
      auctionId,
      teamId,
      action: 'DECLARE',
      squadSize: 2,
      remainingPurse: '500.00',
      completedBefore: 0,
      completedAfter: 1,
      allTeamsCompleted: false,
      allowNewPlayerActivation: true,
    });
  });

  it('preserves the verified overseas count', () => {
    expect(fixture().read().overseasPlayers).toBe(1);
  });

  it('returns an immutable declaration plan', () => {
    expect(Object.isFrozen(fixture().read())).toBe(true);
  });

  it('rejects a squad below minimum size', () => {
    const f = fixture();
    f.raw.trustedTeams[0].currentSquadSize = 1;
    expect(() => f.read()).toThrow('Minimum squad size');
  });

  it('rejects excessive squad size', () => {
    const f = fixture();
    f.raw.trustedTeams[0].currentSquadSize = 5;
    expect(() => f.read()).toThrow();
  });

  it('rejects excessive overseas composition', () => {
    const f = fixture();
    f.raw.trustedTeams[0].currentSquadSize = 3;
    f.raw.trustedTeams[0].currentOverseasPlayers = 3;
    expect(() => f.read()).toThrow('Mandatory squad composition');
  });

  it('rejects an already completed team', () => {
    const f = fixture();
    f.raw.trustedTeams[0].completed = true;
    f.raw.completedTeamCount = 1;
    expect(() => f.read()).toThrow('already completed');
  });

  it('rejects an unknown team', () => {
    expect(() => fixture().read(id(999))).toThrow(
      'unknown participating team',
    );
  });

  it('rejects duplicate team identities', () => {
    const f = fixture();
    f.raw.trustedTeams[1].teamId = teamId;
    expect(() => f.read()).toThrow('invalid reconstructed team');
  });

  it('rejects inconsistent completion counts', () => {
    const f = fixture();
    f.raw.completedTeamCount = 1;
    expect(() => f.read()).toThrow('inconsistent completion count');
  });

  it('rejects inconsistent team inventory size', () => {
    const f = fixture();
    f.raw.totalTeamCount = 3;
    expect(() => f.read()).toThrow('invalid verified team inventory');
  });

  it('rejects a different auction identity', () => {
    const f = fixture();
    f.raw.auctionId = id(999);
    expect(() => f.read()).toThrow('invalid verified team inventory');
  });

  it('rejects an unresolved leading reauction bid', () => {
    const f = fixture();
    f.active(teamId);
    expect(() => f.read()).toThrow('unresolved leading bid');
  });

  it('rejects an expired but unsettled leading bid', () => {
    const f = fixture();
    f.active(teamId);
    f.raw.activeState!.expired = true;
    expect(() => f.read()).toThrow('unresolved leading bid');
  });

  it('allows declaration by a non-leading team', () => {
    const f = fixture();
    f.active(id(11));
    expect(f.read().hasOutstandingSettlement).toBe(true);
  });

  it('preserves an outstanding attempt without bids', () => {
    const f = fixture();
    f.active(null);
    expect(f.read().hasOutstandingSettlement).toBe(true);
  });

  it('rejects a foreign leading team', () => {
    const f = fixture();
    f.active(id(999));
    expect(() => f.read()).toThrow('invalid outstanding reauction');
  });

  it('rejects a contradictory highest bid', () => {
    const f = fixture();
    f.active(null);
    f.raw.activeState!.highestBid = '100.00';
    expect(() => f.read()).toThrow('invalid outstanding reauction');
  });

  it('rejects a foreign active auction', () => {
    const f = fixture();
    f.active(null);
    f.raw.activeState!.auctionId = id(999);
    expect(() => f.read()).toThrow('invalid outstanding reauction');
  });

  it('stops activation when the last team declares', () => {
    const f = fixture();
    f.raw.trustedTeams[1].completed = true;
    f.raw.completedTeamCount = 1;
    expect(f.read()).toMatchObject({
      completedAfter: 2,
      allTeamsCompleted: true,
      hasOutstandingSettlement: false,
      allowNewPlayerActivation: false,
    });
  });

  it('requires outstanding settlement after the last declaration', () => {
    const f = fixture();
    f.raw.trustedTeams[1].completed = true;
    f.raw.completedTeamCount = 1;
    f.active(null);
    expect(f.read()).toMatchObject({
      allTeamsCompleted: true,
      hasOutstandingSettlement: true,
      allowNewPlayerActivation: false,
    });
  });

  it('does not mutate reconstructed team state', () => {
    const f = fixture();
    const before = JSON.stringify(f.raw);
    f.read();
    expect(JSON.stringify(f.raw)).toBe(before);
  });
});

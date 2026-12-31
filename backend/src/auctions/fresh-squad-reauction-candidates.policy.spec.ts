import { describe, expect, it } from 'vitest';

import {
  filterHistoricalReauctionCandidates,
} from './fresh-squad-reauction-candidates.policy.js';

import type {
  ReauctionCandidate,
} from './fresh-squad-reauction-eligibility.policy.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture() {
  const candidates: ReauctionCandidate[] =
    [1, 2, 3].map(n => ({
      auctionPlayerId: id(n),
      status: 'UNSOLD',
      belongsToFinalizedPool: true,
      basePrice: '100.00',
      isOverseas: false,
    }));

  const teams = [10, 11].map(n => ({
    teamId: id(n),
    purchasedPlayerIds: [] as string[],
  }));

  type Attempt = Parameters<
    typeof filterHistoricalReauctionCandidates
  >[1][number];

  const attempts: Attempt[] = [];

  return {
    candidates,
    teams,
    attempts,
    read: () => filterHistoricalReauctionCandidates(
      candidates, attempts, teams,
    ),
  };
}

describe('Historical reauction candidate filtering', () => {
  it('preserves original eligible candidates', () => {
    const f = fixture();
    expect(f.read()).toEqual(f.candidates);
  });

  it('excludes a previously purchased candidate', () => {
    const f = fixture();

    f.attempts.push({
      auctionPlayerId: id(1),
      roundNumber: 1,
      status: 'SOLD',
    });

    f.teams[0].purchasedPlayerIds.push(id(1));

    expect(f.read().map(p => p.auctionPlayerId))
      .toEqual([id(2), id(3)]);
  });

  it('preserves a candidate unsold across multiple rounds', () => {
    const f = fixture();

    for (const roundNumber of [1, 2, 3]) {
      f.attempts.push({
        auctionPlayerId: id(1),
        roundNumber,
        status: 'UNSOLD',
      });
    }

    expect(f.read()).toHaveLength(3);
  });

  it('handles unordered historical attempts', () => {
    const f = fixture();

    f.attempts.push(
      {
        auctionPlayerId: id(1),
        roundNumber: 2,
        status: 'SOLD',
      },
      {
        auctionPlayerId: id(1),
        roundNumber: 1,
        status: 'UNSOLD',
      },
    );

    f.teams[0].purchasedPlayerIds.push(id(1));

    expect(f.read()).toHaveLength(2);
  });

  it('excludes terminally omitted candidates', () => {
    const f = fixture();

    f.attempts.push({
      auctionPlayerId: id(2),
      roundNumber: 1,
      status: 'NOT_AUCTIONED',
    });

    expect(f.read().map(p => p.auctionPlayerId))
      .toEqual([id(1), id(3)]);
  });

  it('rejects a sale missing from squad accounting', () => {
    const f = fixture();

    f.attempts.push({
      auctionPlayerId: id(1),
      roundNumber: 1,
      status: 'SOLD',
    });

    expect(f.read).toThrow();
  });

  it('rejects a purchase without a settled attempt', () => {
    const f = fixture();

    f.teams[0].purchasedPlayerIds.push(id(1));

    expect(f.read).toThrow();
  });

  it('rejects duplicate purchases across teams', () => {
    const f = fixture();

    f.teams[0].purchasedPlayerIds.push(id(1));
    f.teams[1].purchasedPlayerIds.push(id(1));

    expect(f.read).toThrow();
  });

  it('rejects duplicate attempts in the same round', () => {
    const f = fixture();

    const attempt = {
      auctionPlayerId: id(1),
      roundNumber: 1,
      status: 'UNSOLD' as const,
    };

    f.attempts.push(attempt, attempt);

    expect(f.read).toThrow();
  });

  it('rejects attempts after a completed sale', () => {
    const f = fixture();

    f.attempts.push(
      {
        auctionPlayerId: id(1),
        roundNumber: 1,
        status: 'SOLD',
      },
      {
        auctionPlayerId: id(1),
        roundNumber: 2,
        status: 'UNSOLD',
      },
    );

    f.teams[0].purchasedPlayerIds.push(id(1));

    expect(f.read).toThrow();
  });

  it('rejects attempts after terminal omission', () => {
    const f = fixture();

    f.attempts.push(
      {
        auctionPlayerId: id(1),
        roundNumber: 1,
        status: 'NOT_AUCTIONED',
      },
      {
        auctionPlayerId: id(1),
        roundNumber: 2,
        status: 'UNSOLD',
      },
    );

    expect(f.read).toThrow();
  });

  it('rejects unknown original players', () => {
    const f = fixture();

    f.attempts.push({
      auctionPlayerId: id(999),
      roundNumber: 1,
      status: 'UNSOLD',
    });

    expect(f.read).toThrow();
  });

  it.each([0, -1, 1.5, NaN, 2147483648])(
    'rejects invalid round number %s',
    roundNumber => {
      const f = fixture();

      f.attempts.push({
        auctionPlayerId: id(1),
        roundNumber,
        status: 'UNSOLD',
      });

      expect(f.read).toThrow();
    },
  );

  it('rejects duplicate original candidates', () => {
    const f = fixture();

    f.candidates.push(f.candidates[0]);

    expect(f.read).toThrow();
  });

  it('rejects duplicate historical teams', () => {
    const f = fixture();

    f.teams.push(f.teams[0]);

    expect(f.read).toThrow();
  });

  it('allows verified original purchases outside unsold pool', () => {
    const f = fixture();

    f.teams[0].purchasedPlayerIds.push(id(900));

    expect(f.read()).toHaveLength(3);
  });

  it('preserves base prices and overseas classification', () => {
    const f = fixture();

    f.candidates[0] = {
      ...f.candidates[0],
      basePrice: '250.00',
      isOverseas: true,
    };

    expect(f.read()[0]).toEqual(f.candidates[0]);
  });

  it('returns immutable independent candidate records', () => {
    const f = fixture();

    const result = f.read();

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
    expect(result[0]).not.toBe(f.candidates[0]);
  });

  it('does not mutate original input arrays', () => {
    const f = fixture();

    const before = structuredClone(f.candidates);

    f.read();

    expect(f.candidates).toEqual(before);
  });
});

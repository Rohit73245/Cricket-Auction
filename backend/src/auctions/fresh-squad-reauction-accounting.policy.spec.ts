import { describe, expect, it } from 'vitest';

import {
  reconcileFreshSquadReauctionAccounting as reconcile,
} from './fresh-squad-reauction-accounting.policy.js';

type Input = Parameters<typeof reconcile>[0];

type Original = Input['originalResults'][number];

type Attempt = Input['attempts'][number];

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function original(
  n: number,
  overrides: Partial<Original> = {},
): Original {
  return {
    auctionPlayerId: id(n),
    status: 'UNSOLD',
    basePrice: '100.00',
    soldPrice: null,
    teamId: null,
    isOverseas: false,
    ...overrides,
  };
}

function attempt(
  n: number,
  roundNumber = 1,
  overrides: Partial<Attempt> = {},
): Attempt {
  return {
    attemptId: id(100 + n),
    auctionPlayerId: id(n),
    roundNumber,
    status: 'UNSOLD',
    basePrice: '100.00',
    soldPrice: null,
    teamId: null,
    ...overrides,
  };
}

function fixture(
  overrides: Partial<Input> = {},
): Input {
  return {
    originalResults: [
      original(1),
      original(2, { isOverseas: true }),
    ],
    attempts: [],
    teams: [
      {
        teamId: id(10),
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
      },
      {
        teamId: id(11),
        totalPurse: '1000.00',
        remainingPurse: '1000.00',
      },
    ],
    ...overrides,
  };
}

function remaining(value: string): Input['teams'] {
  const teams = fixture().teams;

  return [
    { ...teams[0], remainingPurse: value },
    teams[1],
  ];
}

describe('Fresh Squad historical reauction accounting', () => {
  it('reconciles an entirely unsold original auction', () => {
    const result = reconcile(fixture());

    expect(result).toHaveLength(2);

    expect(result[0]).toMatchObject({
      squadSize: 0,
      overseasPlayers: 0,
      spentMinor: 0n,
      remainingMinor: 100000n,
    });
  });

  it('accounts for original purchases', () => {
    const result = reconcile(fixture({
      originalResults: [
        original(1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '150.00',
        }),
      ],
      teams: remaining('850.00'),
    }));

    expect(result[0]).toMatchObject({
      squadSize: 1,
      spentMinor: 15000n,
    });
  });

  it('accounts for reauction purchases', () => {
    const result = reconcile(fixture({
      attempts: [
        attempt(1, 1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '120.00',
        }),
      ],
      teams: remaining('880.00'),
    }));

    expect(result[0]).toMatchObject({
      squadSize: 1,
      spentMinor: 12000n,
      purchasedPlayerIds: [id(1)],
    });
  });

  it('combines original and reauction purchases', () => {
    const result = reconcile(fixture({
      originalResults: [
        original(1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '150.00',
        }),
        original(2, { isOverseas: true }),
      ],
      attempts: [
        attempt(2, 1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '200.00',
        }),
      ],
      teams: remaining('650.00'),
    }));

    expect(result[0]).toMatchObject({
      squadSize: 2,
      overseasPlayers: 1,
      spentMinor: 35000n,
      remainingMinor: 65000n,
      purchasedPlayerIds: [id(1), id(2)],
    });
  });

  it('allows repeated unsold attempts across rounds', () => {
    expect(reconcile(fixture({
      attempts: [
        attempt(1, 1),
        attempt(1, 2, { attemptId: id(201) }),
      ],
    }))[0].squadSize).toBe(0);
  });

  it('counts a later successful sale exactly once', () => {
    const result = reconcile(fixture({
      attempts: [
        attempt(1, 1),
        attempt(1, 2, {
          attemptId: id(201),
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '100.00',
        }),
      ],
      teams: remaining('900.00'),
    }));

    expect(result[0].squadSize).toBe(1);
    expect(result[0].spentMinor).toBe(10000n);
  });

  it('processes attempts in historical round order', () => {
    const result = reconcile(fixture({
      attempts: [
        attempt(1, 2, {
          attemptId: id(201),
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '100.00',
        }),
        attempt(1, 1),
      ],
      teams: remaining('900.00'),
    }));

    expect(result[0].squadSize).toBe(1);
  });

  it('rejects reauction of an originally sold player', () => {
    expect(() => reconcile(fixture({
      originalResults: [
        original(1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '100.00',
        }),
      ],
      attempts: [attempt(1)],
      teams: remaining('900.00'),
    }))).toThrow();
  });

  it('rejects a second sale of the same player', () => {
    const sale = {
      status: 'SOLD',
      teamId: id(10),
      soldPrice: '100.00',
    } as const;

    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, sale),
        attempt(1, 2, {
          ...sale,
          attemptId: id(201),
        }),
      ],
      teams: remaining('800.00'),
    }))).toThrow();
  });

  it('rejects attempts after a successful sale', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '100.00',
        }),
        attempt(1, 2, { attemptId: id(201) }),
      ],
      teams: remaining('900.00'),
    }))).toThrow();
  });

  it('rejects duplicate attempts within one round', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1),
        attempt(1, 1, { attemptId: id(201) }),
      ],
    }))).toThrow();
  });

  it('rejects duplicate attempt identities', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1),
        attempt(2, 1, { attemptId: id(101) }),
      ],
    }))).toThrow();
  });

  it('rejects unknown original player references', () => {
    expect(() => reconcile(fixture({
      attempts: [attempt(99)],
    }))).toThrow();
  });

  it('rejects changed reauction base prices', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, { basePrice: '90.00' }),
      ],
    }))).toThrow();
  });

  it('rejects sales below original base price', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '99.00',
        }),
      ],
    }))).toThrow();
  });

  it('rejects unknown purchasing teams', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, {
          status: 'SOLD',
          teamId: id(99),
          soldPrice: '100.00',
        }),
      ],
    }))).toThrow();
  });

  it('rejects unsold attempts containing a team', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, { teamId: id(10) }),
      ],
    }))).toThrow();
  });

  it('rejects unsold attempts containing a sale price', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, { soldPrice: '100.00' }),
      ],
    }))).toThrow();
  });

  it('does not charge for NOT_AUCTIONED attempts', () => {
    expect(reconcile(fixture({
      attempts: [
        attempt(1, 1, { status: 'NOT_AUCTIONED' }),
      ],
    }))[0].spentMinor).toBe(0n);
  });

  it('rejects later attempts after final omission', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, { status: 'NOT_AUCTIONED' }),
        attempt(1, 2, { attemptId: id(201) }),
      ],
    }))).toThrow();
  });

  it('rejects duplicate original player identities', () => {
    expect(() => reconcile(fixture({
      originalResults: [original(1), original(1)],
    }))).toThrow();
  });

  it('rejects duplicate team identities', () => {
    const team = fixture().teams[0];

    expect(() => reconcile(fixture({
      teams: [team, team],
    }))).toThrow();
  });

  it('rejects incorrect remaining purse', () => {
    expect(() => reconcile(fixture({
      teams: remaining('999.00'),
    }))).toThrow();
  });

  it('rejects remaining purse above initial purse', () => {
    expect(() => reconcile(fixture({
      teams: remaining('1001.00'),
    }))).toThrow();
  });

  it('rejects expenditure above initial purse', () => {
    expect(() => reconcile(fixture({
      attempts: [
        attempt(1, 1, {
          status: 'SOLD',
          teamId: id(10),
          soldPrice: '1001.00',
        }),
      ],
    }))).toThrow();
  });

  it.each([
    '100',
    '100.0',
    '100.001',
    '-100.00',
    'NaN',
    '1e2',
    '0100.00',
  ])('rejects invalid monetary format %s', basePrice => {
    expect(() => reconcile(fixture({
      originalResults: [
        original(1, { basePrice }),
      ],
    }))).toThrow();
  });

  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    2147483648,
  ])('rejects invalid round number %s', roundNumber => {
    expect(() => reconcile(fixture({
      attempts: [attempt(1, roundNumber)],
    }))).toThrow();
  });

  it('returns immutable accounting results', () => {
    const result = reconcile(fixture());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);

    expect(
      Object.isFrozen(result[0].purchasedPlayerIds),
    ).toBe(true);
  });

  it('does not mutate historical input', () => {
    const attempts = Object.freeze([
      attempt(1, 2, { attemptId: id(201) }),
      attempt(1, 1),
    ]);

    reconcile(fixture({ attempts }));

    expect(attempts[0].roundNumber).toBe(2);
  });
});

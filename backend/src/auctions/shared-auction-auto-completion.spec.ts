import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  readOfficialFreshSquadPostSettlementState,
} from './shared-auction-squad-declaration-state.js';

import {
  completeFreshSquadAtMaximum,
} from './shared-auction-auto-completion.js';

vi.mock('./shared-auction-squad-declaration-state.js', () => ({
  readOfficialFreshSquadPostSettlementState: vi.fn(),
}));

const NOW = Date.parse('2026-12-30T09:00:00.000Z');

const auctionId = 'auction-1';
const teamId = 'team-1';
const settledPlayerId = 'settled-player-1';
const ownerUserId = 'owner-1';

function fixture() {
  const state = {
    auctionId,
    teamId,
    ownerUserId,
    phase: 'BIDDING',
    squadSize: 25,
    overseasCount: 8,
    remainingPurse: 100000n,
    minimumSquadSize: 18,
    maximumSquadSize: 25 as number | null,
    mandatoryCompositionSatisfied: true,
    hasOutstandingLeadingBid: false,
    hasOutstandingRtmObligation: false,
  };

  const db = {
    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  type State = Awaited<
    ReturnType<typeof readOfficialFreshSquadPostSettlementState>
  >;

  vi.mocked(readOfficialFreshSquadPostSettlementState)
    .mockResolvedValue(state as State);

  function run() {
    return completeFreshSquadAtMaximum(
      tx,
      auctionId,
      teamId,
      settledPlayerId,
    );
  }

  return { state, db, tx, run };
}

type Fixture = ReturnType<typeof fixture>;

describe('Automatic maximum-squad completion', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('automatically completes a valid maximum-size squad', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      auctionId,
      teamId,
      squadCompleted: true,
      squadCompletedAt: new Date(NOW).toISOString(),
      squadCompletionSource: 'AUTO_MAXIMUM',
      squadSize: 25,
      overseasCount: 8,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses the original settlement transaction and identifiers', async () => {
    const f = fixture();

    await f.run();

    expect(readOfficialFreshSquadPostSettlementState)
      .toHaveBeenCalledExactlyOnceWith(
        f.tx,
        auctionId,
        teamId,
        settledPlayerId,
      );
  });

  it('writes only permanent completion metadata using CAS', async () => {
    const f = fixture();

    await f.run();

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: teamId,
          auctionId,
          ownerUserId,
          squadCompletedAt: null,
          squadCompletionSource: null,
        },
        data: {
          squadCompletedAt: new Date(NOW),
          squadCompletionSource: 'AUTO_MAXIMUM',
        },
      });
  });

  it('validates trusted state before writing', async () => {
    const f = fixture();

    await f.run();

    expect(
      vi.mocked(readOfficialFreshSquadPostSettlementState)
        .mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.db.auctionTeam.updateMany
        .mock.invocationCallOrder[0],
    );
  });

  it.each([0, 17, 18, 24])(
    'does not complete a squad containing %i players',
    async squadSize => {
      const f = fixture();

      f.state.squadSize = squadSize;

      await expect(f.run()).resolves.toBeNull();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('does not auto-complete without a configured maximum', async () => {
    const f = fixture();

    f.state.maximumSquadSize = null;

    await expect(f.run()).resolves.toBeNull();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('supports a minimum equal to the maximum', async () => {
    const f = fixture();

    f.state.minimumSquadSize = 25;

    await expect(f.run()).resolves.toMatchObject({
      squadCompleted: true,
    });
  });

  const invalidCases: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'wrong auction',
      change: f => {
        f.state.auctionId = 'another-auction';
      },
    },
    {
      name: 'wrong team',
      change: f => {
        f.state.teamId = 'another-team';
      },
    },
    {
      name: 'wrong phase',
      change: f => {
        f.state.phase = 'SET_PREPARATION';
      },
    },
    {
      name: 'missing owner',
      change: f => {
        f.state.ownerUserId = '';
      },
    },
    {
      name: 'negative squad size',
      change: f => {
        f.state.squadSize = -1;
      },
    },
    {
      name: 'fractional squad size',
      change: f => {
        f.state.squadSize = 24.5;
      },
    },
    {
      name: 'non-finite squad size',
      change: f => {
        f.state.squadSize = NaN;
      },
    },
    {
      name: 'excessive squad size',
      change: f => {
        f.state.squadSize = 26;
      },
    },
    {
      name: 'negative minimum',
      change: f => {
        f.state.minimumSquadSize = -1;
      },
    },
    {
      name: 'fractional minimum',
      change: f => {
        f.state.minimumSquadSize = 17.5;
      },
    },
    {
      name: 'maximum below minimum',
      change: f => {
        f.state.maximumSquadSize = 17;
      },
    },
    {
      name: 'fractional maximum',
      change: f => {
        f.state.maximumSquadSize = 25.5;
      },
    },
    {
      name: 'non-finite maximum',
      change: f => {
        f.state.maximumSquadSize = Infinity;
      },
    },
    {
      name: 'unresolved leading bid',
      change: f => {
        f.state.hasOutstandingLeadingBid = true;
      },
    },
    {
      name: 'unresolved RTM obligation',
      change: f => {
        f.state.hasOutstandingRtmObligation = true;
      },
    },
    {
      name: 'mandatory composition violation at maximum',
      change: f => {
        f.state.mandatoryCompositionSatisfied = false;
      },
    },
  ];

  it.each(invalidCases)(
    'rejects $name before writing',
    async ({ change }) => {
      const f = fixture();

      change(f);

      await expect(f.run()).rejects.toThrow();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('propagates trusted reader failure without writing', async () => {
    const f = fixture();

    vi.mocked(readOfficialFreshSquadPostSettlementState)
      .mockRejectedValue(new Error('Invalid settlement'));

    await expect(f.run()).rejects.toThrow(
      'Invalid settlement',
    );

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([0, 2])(
    'rejects unexpected completion update count %i',
    async count => {
      const f = fixture();

      f.db.auctionTeam.updateMany
        .mockResolvedValue({ count });

      await expect(f.run()).rejects.toThrow(
        'state changed',
      );
    },
  );

  it('propagates database write failure', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockRejectedValue(new Error('Write failed'));

    await expect(f.run()).rejects.toThrow(
      'Write failed',
    );
  });
});

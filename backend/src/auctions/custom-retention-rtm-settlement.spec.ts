import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  loadExistingLeagueLiveRtmOrigin,
} from './existing-league-retention-rtm-origin.js';

import {
  inspectExistingLeagueLiveRtmEligibility,
} from './custom-retention-rtm-live-authority.js';

import {
  validateCustomRetentionRtmPurchaseTransaction,
} from './custom-retention-rtm-purchase.js';

import {
  advanceStoredRtmDecision,
  readDatabaseUtcTimestamp,
} from './custom-retention-rtm-store.js';

import {
  advanceRtmDecision,
  startRtmDecision,
} from './custom-retention-rtm-decision.js';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

import {
  advanceAuthorizedExistingLeagueRtmDecision,
  advanceAuthorizedRtmDecisionForOrigin,
} from './custom-retention-rtm-settlement.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./existing-league-retention-rtm-origin.js', () => ({
  loadExistingLeagueLiveRtmOrigin: vi.fn(),
}));

vi.mock('./custom-retention-rtm-live-authority.js', () => ({
  inspectExistingLeagueLiveRtmEligibility: vi.fn(),
  inspectLiveRtmEligibilityForOrigin: vi.fn(),
}));

vi.mock('./custom-retention-rtm-purchase.js', () => ({
  validateCustomRetentionRtmPurchaseTransaction: vi.fn(),
}));

vi.mock('./custom-retention-rtm-store.js', () => ({
  advanceStoredRtmDecision: vi.fn(),
  readDatabaseUtcTimestamp: vi.fn(),
}));

const digest = 'a'.repeat(64);

const auth = {
  identity: {
    userId: 'user',
    sessionId: 'session',
  },
} as AuthenticatedSession;

function fixture() {
  const state = startRtmDecision({
    auctionId: 'auction',
    auctionPlayerId: 'auction-player',
    formerTeamId: 'former',
    highestBidderTeamId: 'bidder',
    highestBidPrice: '10.00',
    nowMs: 100,
  });

  const row = {
    ...state,
    initialPrice: { toFixed: () => state.initialPrice },
    currentPrice: { toFixed: () => state.currentPrice },
    originDigest: digest,
    acceptedBidId: 'accepted-bid',
    settledAt: null,
  };

  const dbClockMs = 5000n;
  const dbUtcTimestamp = new Date(Number(dbClockMs));

  const mocks = {
    $queryRaw: vi.fn().mockResolvedValue([{ nowMs: dbClockMs }]),
    auctionCustomRetentionRtmDecision: {
      findUnique: vi.fn().mockResolvedValue(row),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionPlayer: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'auction-player',
        playerId: 'player',
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const tx = mocks as unknown as Prisma.TransactionClient;

  const continueSettlement = vi.fn().mockResolvedValue(undefined);

  const execute = (
    kind: 'DECLINE' | 'EXERCISE' = 'DECLINE',
  ) => advanceAuthorizedExistingLeagueRtmDecision(
    tx,
    auth,
    'auction',
    'auction-player',
    {
      kind,
      actorTeamId: 'former',
      expectedRevision: 0,
    },
    continueSettlement,
  );

  vi.mocked(advanceStoredRtmDecision).mockImplementation(
    async (transaction, _binding, command, verifier) => {
      await verifier(transaction, state, command);

      return advanceRtmDecision(
        state,
        {
          ...command,
          nowMs: command.kind === 'EXPIRE' ? 15100 : 101,
        },
        () => undefined,
      );
    },
  );

  vi.mocked(readDatabaseUtcTimestamp).mockResolvedValue(dbUtcTimestamp);

  return {
    row,
    tx,
    mocks,
    execute,
    continueSettlement,
    dbUtcTimestamp,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(authorizeAuctionTransaction).mockImplementation(
    async (_tx, _auth, request) => ({
      auctionId: request.auctionId,
      permission: request.permission,
      teamId: request.teamId ?? null,
      userId: 'user',
      sessionId: 'session',
      emailVerified: true,
      sessionExpiresAt: Date.now() + 60000,
    } as Awaited<ReturnType<typeof authorizeAuctionTransaction>>),
  );

  vi.mocked(loadExistingLeagueLiveRtmOrigin).mockResolvedValue({
    live: {
      originDigest: digest,
      purchaseContext: {
        pool: [{
          playerId: 'player',
          formerTeamId: 'former',
        }],
      },
    },
  } as unknown as Awaited<
    ReturnType<typeof loadExistingLeagueLiveRtmOrigin>
  >);

  vi.mocked(
    inspectExistingLeagueLiveRtmEligibility,
  ).mockResolvedValue({
    eligibility: {
      eligible: true,
    },
  } as Awaited<
    ReturnType<typeof inspectExistingLeagueLiveRtmEligibility>
  >);

  vi.mocked(
    validateCustomRetentionRtmPurchaseTransaction,
  ).mockImplementation(
    async (_tx, _context, input) =>
      exactAuctionMoney(input.amount),
  );
});

describe('Internal authorized RTM settlement orchestration', () => {
  it('settles a decline at the accepted price', async () => {
    const f = fixture();
    const result = await f.execute();

    expect(result.settlement?.winningTeamId).toBe('bidder');

    expect(f.mocks.auctionTeam.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          remainingPurse: { decrement: '10.00' },
        },
      }),
    );

    expect(
      f.mocks.auctionPlayer.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SOLD',
          teamId: 'bidder',
          soldPrice: '10.00',
          completedAt: f.dbUtcTimestamp,
        }),
      }),
    );

    expect(
      f.mocks.auctionCustomRetentionRtmDecision.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { settledAt: f.dbUtcTimestamp },
      }),
    );

    expect(f.continueSettlement).toHaveBeenCalledTimes(1);
  });

  it('supports Fully Customised shared settlement with DB UTC clock', async () => {
    const f = fixture();
    const result = await advanceAuthorizedRtmDecisionForOrigin(
      f.tx,
      auth,
      {
        auctionId: 'auction',
        originDigest: digest,
        slots: {
          rules: {
            mode: 'CUSTOM',
            maximumSquadSize: 25,
            maximumRetentionSlots: 4,
            rtmEnabled: true,
          },
          teamCodes: ['FORMER', 'BIDDER'],
          previousPlayers: [],
          retentions: [],
        },
        purchaseContext: {
          auctionId: 'auction',
          mode: 'CUSTOM',
          rules: {} as never,
          teams: [],
          pool: [{
            playerId: 'player',
            basePrice: '5.00',
            isOverseas: null,
            formerTeamId: 'former',
          }],
          retained: [],
        },
      },
      'auction-player',
      {
        kind: 'DECLINE',
        actorTeamId: 'former',
        expectedRevision: 0,
      },
      f.continueSettlement,
    );

    expect(result.settlement?.winningTeamId).toBe('bidder');
    expect(readDatabaseUtcTimestamp).toHaveBeenCalledWith(f.tx);
    expect(f.mocks.auctionPlayer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ completedAt: f.dbUtcTimestamp }),
      }),
    );
  });

  it('exercise opens another window without deducting a purse', async () => {
    const f = fixture();
    const result = await f.execute('EXERCISE');

    expect(result.decision.phase).toBe('HIGHEST_BIDDER_FINAL_PRICE');
    expect(result.settlement).toBeNull();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();

    expect(
      inspectExistingLeagueLiveRtmEligibility,
    ).toHaveBeenCalledWith(
      f.tx, 'auction', 'auction-player', '10.00',
    );
  });

  it('requires host CONTROL permission for expiry', async () => {
    const f = fixture();

    const result = await advanceAuthorizedExistingLeagueRtmDecision(
      f.tx, auth, 'auction', 'auction-player',
      { kind: 'EXPIRE', expectedRevision: 0 },
      f.continueSettlement,
    );

    expect(authorizeAuctionTransaction).toHaveBeenCalledWith(
      f.tx, auth,
      { auctionId: 'auction', permission: 'CONTROL' },
    );

    expect(result.decision.outcome).toBe('FORMER_TEAM_EXPIRED');
  });

  it('rejects a substituted origin digest', async () => {
    const f = fixture();

    f.mocks.auctionCustomRetentionRtmDecision.findUnique
      .mockResolvedValue({ ...f.row, originDigest: 'b'.repeat(64) });

    await expect(f.execute()).rejects.toThrow();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an already settled decision', async () => {
    const f = fixture();

    f.mocks.auctionCustomRetentionRtmDecision.findUnique
      .mockResolvedValue({ ...f.row, settledAt: new Date() });

    await expect(f.execute()).rejects.toThrow();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a stale decision revision', async () => {
    const f = fixture();

    f.mocks.auctionCustomRetentionRtmDecision.findUnique
      .mockResolvedValue({ ...f.row, revision: 1 });

    await expect(f.execute()).rejects.toThrow();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects failed purchase validation before settlement', async () => {
    const f = fixture();

    vi.mocked(validateCustomRetentionRtmPurchaseTransaction)
      .mockRejectedValue(new Error('Insufficient purse'));

    await expect(f.execute()).rejects.toThrow('Insufficient purse');
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('rejects incorrect purchase amount reconciliation', async () => {
    const f = fixture();

    vi.mocked(validateCustomRetentionRtmPurchaseTransaction)
      .mockResolvedValue(1n);

    await expect(f.execute()).rejects.toThrow();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('does not allocate the player when purse update fails', async () => {
    const f = fixture();

    f.mocks.auctionTeam.updateMany.mockResolvedValue({ count: 0 });

    await expect(f.execute()).rejects.toThrow('purse update failed');

    expect(f.mocks.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(f.continueSettlement).not.toHaveBeenCalled();
  });

  it('does not mark settlement when allocation fails', async () => {
    const f = fixture();

    f.mocks.auctionPlayer.updateMany.mockResolvedValue({ count: 0 });

    await expect(f.execute()).rejects.toThrow('player settlement failed');

    expect(
      f.mocks.auctionCustomRetentionRtmDecision.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('does not continue the queue when marker persistence fails', async () => {
    const f = fixture();

    f.mocks.auctionCustomRetentionRtmDecision.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(f.execute()).rejects.toThrow('settlement marker failed');
    expect(f.continueSettlement).not.toHaveBeenCalled();
  });

  it('propagates queue continuation failure to the enclosing transaction', async () => {
    const f = fixture();

    f.continueSettlement.mockRejectedValue(new Error('Queue failed'));

    await expect(f.execute()).rejects.toThrow('Queue failed');
  });
});

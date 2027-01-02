import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  loadExistingLeagueLiveRtmOrigin,
} from './existing-league-retention-rtm-origin.js';

import {
  validateCustomRetentionRtmPurchaseTransaction,
} from './custom-retention-rtm-purchase.js';

import {
  advanceStoredRtmDecision,
  readDatabaseUtcTimestamp,
  serverClock,
} from './custom-retention-rtm-store.js';

import {
  advanceRtmDecision,
  startRtmDecision,
} from './custom-retention-rtm-decision.js';

import {
  processExpiredRtmDecisions,
  processSingleExpiredRtmDecision,
} from './custom-retention-rtm-expiry.js';

vi.mock('./existing-league-retention-rtm-origin.js', () => ({
  loadExistingLeagueLiveRtmOrigin: vi.fn(),
}));

vi.mock('./custom-retention-rtm-purchase.js', () => ({
  validateCustomRetentionRtmPurchaseTransaction: vi.fn(),
}));

vi.mock('./custom-retention-rtm-store.js', () => ({
  advanceStoredRtmDecision: vi.fn(),
  serverClock: vi.fn(),
  readDatabaseUtcTimestamp: vi.fn(),
}));

const digest = 'a'.repeat(64);
const dbNow = new Date(20000);

function makeTx(options: {
  mode?: 'EXISTING_LEAGUE' | 'CUSTOM';
  status?: string;
  phase?: 'FORMER_TEAM_EXERCISE' | 'HIGHEST_BIDDER_FINAL_PRICE' | 'FORMER_TEAM_MATCH';
  paused?: boolean;
  deadlineAtMs?: bigint;
  originDigest?: string;
  settledAt?: Date | null;
} = {}) {
  const now = new Date();
  const baseState = startRtmDecision({
    auctionId: 'auction-1',
    auctionPlayerId: 'ap-1',
    formerTeamId: 'former',
    highestBidderTeamId: 'bidder',
    highestBidPrice: '10.00',
    nowMs: 1000,
  });

  const row = {
    ...baseState,
    phase: options.phase ?? 'FORMER_TEAM_EXERCISE',
    initialPrice: new Prisma.Decimal('10.00'),
    currentPrice: new Prisma.Decimal('10.00'),
    originDigest: options.originDigest ?? digest,
    acceptedBidId: 'bid-1',
    deadlineAtMs: options.deadlineAtMs ?? 16000n,
    settledAt: options.settledAt ?? null,
  };

  const mocks = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'auction-1' }]),
    auction: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'auction-1',
        mode: options.mode ?? 'EXISTING_LEAGUE',
        format: 'CUSTOM_RETENTION',
        status: options.paused ? 'PAUSED' : (options.status ?? 'ACTIVE'),
        phase: 'BIDDING',
        configurationLockedAt: now,
        queueFinalizedAt: now,
        emergencyPausedAt: options.paused ? now : null,
        emergencyPauseRemainingMs: options.paused ? 5000 : null,
        emergencyPausePhase: options.paused ? 'BIDDING' : null,
        emergencyPausePlayerId: options.paused ? 'ap-1' : null,
        finalReviewStartedAt: null,
        finalReviewEndsAt: null,
      }),
    },
    auctionCustomRetentionRtmDecision: {
      findUnique: vi.fn().mockResolvedValue(row),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionPlayer: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  return {
    tx: mocks as unknown as Prisma.TransactionClient,
    mocks,
    row,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(serverClock).mockResolvedValue(20000);
  vi.mocked(readDatabaseUtcTimestamp).mockResolvedValue(dbNow);
  vi.mocked(validateCustomRetentionRtmPurchaseTransaction).mockResolvedValue(1000n);
  vi.mocked(loadExistingLeagueLiveRtmOrigin).mockResolvedValue({
    live: {
      originDigest: digest,
      purchaseContext: {
        auctionId: 'auction-1',
        mode: 'EXISTING_LEAGUE',
        teams: [],
        pool: [],
        retained: [],
        rules: {} as never,
      },
    },
    slots: {
      rules: { mode: 'EXISTING_LEAGUE', maximumSquadSize: 25 },
      teamCodes: ['FORMER', 'BIDDER'],
      previousPlayers: [],
      retentions: [],
    },
  } as unknown as Awaited<ReturnType<typeof loadExistingLeagueLiveRtmOrigin>>);

  vi.mocked(advanceStoredRtmDecision).mockImplementation(
    async (_tx, _binding, command, verifier) => {
      const state = startRtmDecision({
        auctionId: 'auction-1',
        auctionPlayerId: 'ap-1',
        formerTeamId: 'former',
        highestBidderTeamId: 'bidder',
        highestBidPrice: '10.00',
        nowMs: 1000,
      });

      const currentState =
        command.expectedRevision === 0
          ? state
          : {
              ...state,
              phase: 'HIGHEST_BIDDER_FINAL_PRICE' as const,
              revision: 1,
            };

      await verifier(_tx, currentState, command);

      return advanceRtmDecision(
        currentState,
        { ...command, nowMs: 20000 },
        () => undefined,
      );
    },
  );
});

describe('Automated RTM expiry processor', () => {
  it('skips paused auctions without modifying state', async () => {
    const f = makeTx({ paused: true });
    const afterSettlement = vi.fn();

    const outcome = await processSingleExpiredRtmDecision(
      f.tx, 'auction-1', 'ap-1', { afterSettlement },
    );

    expect(outcome).toEqual({
      kind: 'SKIPPED',
      auctionId: 'auction-1',
      auctionPlayerId: 'ap-1',
      reason: 'PAUSED',
    });
    expect(advanceStoredRtmDecision).not.toHaveBeenCalled();
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
  });

  it('skips decisions whose DB deadline has not arrived', async () => {
    const f = makeTx({ deadlineAtMs: 25000n });
    const outcome = await processSingleExpiredRtmDecision(
      f.tx, 'auction-1', 'ap-1', { afterSettlement: vi.fn() },
    );
    expect(outcome).toEqual({
      kind: 'SKIPPED',
      auctionId: 'auction-1',
      auctionPlayerId: 'ap-1',
      reason: 'NOT_EXPIRED',
    });
  });

  it('advances HIGHEST_BIDDER_FINAL_PRICE expiry to FORMER_TEAM_MATCH without deducting purse', async () => {
    const f = makeTx({ phase: 'HIGHEST_BIDDER_FINAL_PRICE' });
    f.row.revision = 1;
    const afterSettlement = vi.fn();

    const outcome = await processSingleExpiredRtmDecision(
      f.tx, 'auction-1', 'ap-1', { afterSettlement },
    );

    expect(outcome.kind).toBe('ADVANCED_TO_MATCH');
    if (outcome.kind === 'ADVANCED_TO_MATCH') {
      expect(outcome.decision.phase).toBe('FORMER_TEAM_MATCH');
      expect(outcome.decision.currentPrice).toBe('10.00');
    }
    expect(f.mocks.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(afterSettlement).not.toHaveBeenCalled();
  });

  it('settles expired FORMER_TEAM_EXERCISE using DB UTC clock and invokes continuation', async () => {
    const f = makeTx({ phase: 'FORMER_TEAM_EXERCISE' });
    const afterSettlement = vi.fn().mockResolvedValue(undefined);

    const outcome = await processSingleExpiredRtmDecision(
      f.tx, 'auction-1', 'ap-1', { afterSettlement },
    );

    expect(outcome.kind).toBe('SETTLED_EXPIRED');
    expect(f.mocks.auctionTeam.updateMany).toHaveBeenCalledOnce();
    expect(f.mocks.auctionPlayer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SOLD',
          teamId: 'bidder',
          completedAt: dbNow,
        }),
      }),
    );
    expect(f.mocks.auctionCustomRetentionRtmDecision.updateMany)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          data: { settledAt: dbNow },
        }),
      );
    expect(afterSettlement).toHaveBeenCalledOnce();
  });

  it('fails closed when CUSTOM expiry has no verified rule loader', async () => {
    const f = makeTx({ mode: 'CUSTOM' });

    await expect(
      processSingleExpiredRtmDecision(
        f.tx, 'auction-1', 'ap-1', { afterSettlement: vi.fn() },
      ),
    ).rejects.toThrow(/verified custom live rule loader/i);
  });

  it('fails closed on origin digest mismatch', async () => {
    const f = makeTx({ originDigest: 'b'.repeat(64) });

    await expect(
      processSingleExpiredRtmDecision(
        f.tx, 'auction-1', 'ap-1', { afterSettlement: vi.fn() },
      ),
    ).rejects.toThrow(/origin digest mismatch/i);
  });

  it('processes bounded batches inside Serializable transactions', async () => {
    const f = makeTx();
    const prisma = {
      auctionCustomRetentionRtmDecision: {
        findMany: vi.fn().mockResolvedValue([
          { auctionId: 'auction-1', auctionPlayerId: 'ap-1' },
        ]),
      },
      $transaction: vi.fn(async fn => fn({
        ...f.tx,
        $executeRaw: vi.fn().mockResolvedValue(0),
      })),
    };

    const results = await processExpiredRtmDecisions(prisma as never, {
      batchLimit: 100,
      afterSettlement: vi.fn().mockResolvedValue(undefined),
    });

    expect(prisma.auctionCustomRetentionRtmDecision.findMany)
      .toHaveBeenCalledWith(expect.objectContaining({ take: 50 }));
    expect(results).toHaveLength(1);
    expect(results[0]?.kind).toBe('SETTLED_EXPIRED');
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

import {
  assertQueueProgressionAllowedForRtm,
  createPostCommitEventCollector,
  evaluateLiveSettlementOrOpenRtm,
  executeRtmDecisionWithPostCommitEvents,
  loadLiveRtmOriginForAuction,
  processExpiredRtmWithPostCommitEvents,
  runAtomicRtmTransaction,
  type RtmRealtimeEvent,
} from './custom-retention-rtm-runtime-adapter.js';

import { normalizeSharedAuctionRules } from './shared-auction-rules.js';
import type { LoadedLiveRtmOrigin } from './custom-retention-rtm-live-authority.js';
import type { RtmDecisionState } from './custom-retention-rtm-decision.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const auctionPlayerId = '22222222-2222-4222-8222-222222222222';
const teamA = '33333333-3333-4333-8333-333333333333';
const teamB = '44444444-4444-4444-8444-444444444444';
const digest = 'c'.repeat(64);

const pendingDecision: RtmDecisionState = Object.freeze({
  auctionId,
  auctionPlayerId,
  formerTeamId: teamA,
  highestBidderTeamId: teamB,
  initialPrice: '10.00',
  currentPrice: '10.00',
  phase: 'FORMER_TEAM_EXERCISE',
  revision: 0,
  openedAtMs: 1_000_000,
  deadlineAtMs: 1_015_000,
  outcome: null,
  winningTeamId: null,
});

const resolvedDecision: RtmDecisionState = Object.freeze({
  ...pendingDecision,
  phase: 'RESOLVED',
  revision: 1,
  openedAtMs: 1_005_000,
  deadlineAtMs: null,
  outcome: 'FORMER_TEAM_DECLINED',
  winningTeamId: teamB,
});

const mockLoadedOrigin: LoadedLiveRtmOrigin = Object.freeze({
  auctionId,
  originDigest: digest,
  slots: {
    rules: {
      mode: 'CUSTOM' as const,
      maximumSquadSize: 25,
      maximumRetentionSlots: 6,
      rtmEnabled: true,
    },
    teamCodes: ['A', 'B'],
    previousPlayers: [],
    retentions: [],
  },
  purchaseContext: {
    auctionId,
    mode: 'CUSTOM' as const,
    rules: normalizeSharedAuctionRules({
      currency: 'INR',
      teamPurse: '100.00',
      minimumSquadSize: 2,
      maximumSquadSize: 25,
      maximumOverseasPlayers: null,
      bidIncrements: {
        mode: 'FIXED_EXACT',
        tiers: [{ below: 50, increment: 5 }],
        aboveLastTier: { mode: 'FIXED', increment: 10 },
      },
    }),
    teams: [],
    pool: [],
    retained: [],
  },
});

const mockAuth = {
  identity: {
    userId: '55555555-5555-4555-8555-555555555555',
    sessionId: '66666666-6666-4666-8666-666666666666',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  },
} as AuthenticatedSession;

function makeTx(options: {
  outstanding?: { auctionPlayerId: string; phase: string; revision: number } | null;
  hasValidBid?: boolean;
  auction?: Record<string, unknown> | null;
} = {}) {
  const now = new Date();
  return {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ id: auctionId }]),
    auction: {
      findUnique: vi.fn().mockResolvedValue(
        options.auction === undefined
          ? {
              id: auctionId,
              mode: 'CUSTOM',
              format: 'CUSTOM_RETENTION',
              status: 'ACTIVE',
              phase: 'BIDDING',
              configurationLockedAt: now,
              queueFinalizedAt: now,
              emergencyPausedAt: null,
              emergencyPauseRemainingMs: null,
              emergencyPausePhase: null,
              emergencyPausePlayerId: null,
              finalReviewStartedAt: null,
              finalReviewEndsAt: null,
            }
          : options.auction,
      ),
    },
    auctionCustomRetentionRtmDecision: {
      findFirst: vi.fn().mockResolvedValue(options.outstanding ?? null),
    },
    bid: {
      findFirst: vi.fn().mockResolvedValue(
        options.hasValidBid === false ? null : { id: 'bid-1' },
      ),
    },
  } as unknown as Prisma.TransactionClient;
}

describe('Post-commit event collector & atomic transaction wrapper', () => {
  it('withholds events until commit and rejects double flush', () => {
    const collector = createPostCommitEventCollector();
    const order: string[] = [];

    collector.enqueue(() => order.push('event-1'));
    collector.enqueue(() => order.push('event-2'));

    expect(collector.pendingCount()).toBe(2);
    expect(order).toEqual([]);

    collector.flush();
    expect(order).toEqual(['event-1', 'event-2']);
    expect(() => collector.flush()).toThrow(/already flushed/);
    expect(() => collector.enqueue(() => undefined)).toThrow(/closed/);
  });

  it('publishes events strictly after transaction commit', async () => {
    const order: string[] = [];
    const prisma = {
      $transaction: vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<string>) => {
        const result = await work(makeTx());
        order.push('tx-committed');
        return result;
      }),
    } as unknown as Pick<PrismaClient, '$transaction'>;

    const result = await runAtomicRtmTransaction(prisma, async (_tx, enqueue) => {
      order.push('tx-body');
      enqueue(() => order.push('realtime-published'));
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(order).toEqual(['tx-body', 'tx-committed', 'realtime-published']);
  });

  it('discards all queued events when the transaction rolls back', async () => {
    const published: string[] = [];
    const prisma = {
      $transaction: vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<void>) => {
        await work(makeTx());
        throw new Error('commit failed');
      }),
    } as unknown as Pick<PrismaClient, '$transaction'>;

    await expect(
      runAtomicRtmTransaction(prisma, async (_tx, enqueue) => {
        enqueue(() => published.push('should-never-publish'));
      }),
    ).rejects.toThrow('commit failed');

    expect(published).toEqual([]);
  });
});

describe('Shared RTM live origin loading', () => {
  it('fails closed when CUSTOM mode lacks a verified custom live rule loader', async () => {
    await expect(
      loadLiveRtmOriginForAuction(makeTx(), auctionId),
    ).rejects.toThrow(/verified custom live rule loader required/);
  });

  it('fails closed when CUSTOM rule loader returns an overseas restriction', async () => {
    await expect(
      loadLiveRtmOriginForAuction(makeTx(), auctionId, {
        loadCustomRules: async () =>
          normalizeSharedAuctionRules({
            currency: 'INR',
            teamPurse: '100.00',
            minimumSquadSize: 2,
            maximumSquadSize: 25,
            maximumOverseasPlayers: 8,
            bidIncrements: {
              mode: 'FIXED_EXACT',
              tiers: [{ below: 50, increment: 5 }],
              aboveLastTier: { mode: 'FIXED', increment: 10 },
            },
          }),
      }),
    ).rejects.toThrow(/overseas restriction/);
  });

  it('rejects Fresh Squad and paused CUSTOM_RETENTION auctions', async () => {
    const now = new Date();
    await expect(
      loadLiveRtmOriginForAuction(
        makeTx({
          auction: {
            id: auctionId,
            mode: 'EXISTING_LEAGUE',
            format: 'FRESH_SQUAD',
            status: 'ACTIVE',
            phase: 'BIDDING',
            configurationLockedAt: now,
            queueFinalizedAt: now,
            emergencyPausedAt: null,
            emergencyPauseRemainingMs: null,
            emergencyPausePhase: null,
            emergencyPausePlayerId: null,
            finalReviewStartedAt: null,
            finalReviewEndsAt: null,
          },
        }),
        auctionId,
      ),
    ).rejects.toThrow(/CUSTOM_RETENTION/);

    await expect(
      loadLiveRtmOriginForAuction(
        makeTx({
          auction: {
            id: auctionId,
            mode: 'EXISTING_LEAGUE',
            format: 'CUSTOM_RETENTION',
            status: 'PAUSED',
            phase: 'BIDDING',
            configurationLockedAt: now,
            queueFinalizedAt: now,
            emergencyPausedAt: now,
            emergencyPauseRemainingMs: 10000,
            emergencyPausePhase: 'BIDDING',
            emergencyPausePlayerId: auctionPlayerId,
            finalReviewStartedAt: null,
            finalReviewEndsAt: null,
          },
        }),
        auctionId,
      ),
    ).rejects.toThrow(/active matching phase/);
  });
});

describe('Queue progression guard & settlement gate', () => {
  it('blocks queue progression when any outstanding RTM decision exists', async () => {
    await expect(
      assertQueueProgressionAllowedForRtm(
        makeTx({
          outstanding: {
            auctionPlayerId,
            phase: 'RESOLVED',
            revision: 1,
          },
        }),
        auctionId,
      ),
    ).rejects.toThrow(/outstanding RTM decision blocks queue progression/);

    await expect(
      assertQueueProgressionAllowedForRtm(makeTx({ outstanding: null }), auctionId),
    ).resolves.toBeUndefined();
  });

  it('prevents duplicate settlement when an outstanding RTM decision exists', async () => {
    const loadOrigin = vi.fn();
    const published: RtmRealtimeEvent[] = [];
    const collector = createPostCommitEventCollector();

    const result = await evaluateLiveSettlementOrOpenRtm(
      makeTx({
        outstanding: {
          auctionPlayerId,
          phase: 'FORMER_TEAM_EXERCISE',
          revision: 0,
        },
      }),
      { auctionId, auctionPlayerId },
      {
        loadOrigin,
        enqueueEvent: collector.enqueue,
        publishEvent: e => published.push(e),
      },
    );

    expect(result).toEqual({
      kind: 'BLOCKED_BY_OUTSTANDING_RTM',
      auctionId,
      auctionPlayerId,
      phase: 'FORMER_TEAM_EXERCISE',
      revision: 0,
    });
    expect(loadOrigin).not.toHaveBeenCalled();
    expect(collector.pendingCount()).toBe(0);
    expect(published).toEqual([]);
  });

  it('continues ordinary settlement for unsold players without opening RTM', async () => {
    const inspectEligibility = vi.fn();
    const openDecision = vi.fn();
    const collector = createPostCommitEventCollector();

    const result = await evaluateLiveSettlementOrOpenRtm(
      makeTx({ hasValidBid: false }),
      { auctionId, auctionPlayerId },
      {
        loadOrigin: vi.fn().mockResolvedValue(mockLoadedOrigin),
        inspectEligibility,
        openDecision,
        enqueueEvent: collector.enqueue,
      },
    );

    expect(result).toEqual({
      kind: 'CONTINUE_ORDINARY_SETTLEMENT',
      auctionId,
      auctionPlayerId,
      reason: 'NO_VALID_BID',
      eligibility: null,
    });
    expect(inspectEligibility).not.toHaveBeenCalled();
    expect(openDecision).not.toHaveBeenCalled();
  });

  it.each([
    'RTM_DISABLED',
    'PLAYER_NOT_ELIGIBLE',
    'TEAM_WITHOUT_OWNER',
    'FORMER_TEAM_ALREADY_LEADING',
    'NO_REMAINING_RTM_ENTITLEMENT',
  ] as const)(
    'continues ordinary settlement when player is genuinely ineligible (%s)',
    async reason => {
      const openDecision = vi.fn();
      const collector = createPostCommitEventCollector();

      const result = await evaluateLiveSettlementOrOpenRtm(
        makeTx(),
        { auctionId, auctionPlayerId },
        {
          loadOrigin: vi.fn().mockResolvedValue(mockLoadedOrigin),
          inspectEligibility: vi.fn().mockResolvedValue({
            eligibility: { eligible: false, reason },
            opening: null,
          }),
          openDecision,
          enqueueEvent: collector.enqueue,
        },
      );

      expect(result.kind).toBe('CONTINUE_ORDINARY_SETTLEMENT');
      if (result.kind === 'CONTINUE_ORDINARY_SETTLEMENT') {
        expect(result.reason).toBe(reason);
      }
      expect(openDecision).not.toHaveBeenCalled();
      expect(collector.pendingCount()).toBe(0);
    },
  );

  it('fails closed when authoritative provenance is corrupted', async () => {
    const collector = createPostCommitEventCollector();
    const published: RtmRealtimeEvent[] = [];

    await expect(
      evaluateLiveSettlementOrOpenRtm(
        makeTx(),
        { auctionId, auctionPlayerId },
        {
          loadOrigin: vi.fn().mockRejectedValue(
            new Error('Invalid authoritative RTM origin: owner reconciliation'),
          ),
          enqueueEvent: collector.enqueue,
          publishEvent: e => published.push(e),
        },
      ),
    ).rejects.toThrow(/owner reconciliation/);

    expect(collector.pendingCount()).toBe(0);
    expect(published).toEqual([]);
  });

  it('opens an eligible RTM decision before ordinary settlement and defers event until commit', async () => {
    const published: RtmRealtimeEvent[] = [];
    const collector = createPostCommitEventCollector();
    const openDecision = vi.fn().mockResolvedValue(pendingDecision);

    const result = await evaluateLiveSettlementOrOpenRtm(
      makeTx(),
      { auctionId, auctionPlayerId },
      {
        loadOrigin: vi.fn().mockResolvedValue(mockLoadedOrigin),
        inspectEligibility: vi.fn().mockResolvedValue({
          eligibility: {
            eligible: true,
            formerTeamCode: 'A',
            remainingEntitlementAfterMatch: 5,
          },
          opening: {
            auctionId,
            auctionPlayerId,
            formerTeamId: teamA,
            highestBidderTeamId: teamB,
            highestBidPrice: '10.00',
            acceptedBidId: 'bid-1',
            originDigest: digest,
          },
        }),
        openDecision,
        enqueueEvent: collector.enqueue,
        publishEvent: e => published.push(e),
      },
    );

    expect(result).toEqual({
      kind: 'RTM_OPENED',
      auctionId,
      auctionPlayerId,
      decision: pendingDecision,
    });
    expect(openDecision).toHaveBeenCalledTimes(1);
    expect(published).toEqual([]);
    expect(collector.pendingCount()).toBe(1);

    collector.flush();
    expect(published).toHaveLength(1);
    expect(published[0]?.kind).toBe('RTM_OPENED');
  });
});

describe('Authorized RTM execution & expiry adapters', () => {
  it('enforces canonical lock order (authorize -> loadOrigin -> advance) and defers events', async () => {
    const callOrder: string[] = [];
    const published: RtmRealtimeEvent[] = [];
    const collector = createPostCommitEventCollector();

    const outcome = await executeRtmDecisionWithPostCommitEvents(
      makeTx(),
      mockAuth,
      auctionId,
      auctionPlayerId,
      { kind: 'DECLINE', actorTeamId: teamA, expectedRevision: 0 },
      {
        authorize: vi.fn(async () => {
          callOrder.push('authorize');
          return {} as Awaited<ReturnType<typeof import('./auction-transactional-authorization.js').authorizeAuctionTransaction>>;
        }),
        loadOrigin: vi.fn(async () => {
          callOrder.push('loadOrigin');
          return mockLoadedOrigin;
        }),
        advanceDecision: vi.fn(async (_tx, _auth, _loaded, _pid, _cmd, afterSettlement) => {
          callOrder.push('advance');
          const settlement = {
            auctionId,
            auctionPlayerId,
            winningTeamId: teamB,
            price: '10.00',
            decision: resolvedDecision,
          };
          await afterSettlement(_tx, settlement);
          return { decision: resolvedDecision, settlement };
        }),
        afterSettlement: vi.fn(async () => {
          callOrder.push('afterSettlement');
        }),
        enqueueEvent: collector.enqueue,
        publishEvent: e => published.push(e),
      },
    );

    expect(callOrder).toEqual(['authorize', 'loadOrigin', 'advance', 'afterSettlement']);
    expect(outcome.settlement?.winningTeamId).toBe(teamB);
    expect(published).toEqual([]);
    collector.flush();
    expect(published[0]?.kind).toBe('RTM_SETTLED');
  });

  it('propagates continuation rollback and publishes no events', async () => {
    const published: RtmRealtimeEvent[] = [];
    const prisma = {
      $transaction: vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        work(makeTx()),
      ),
    } as unknown as Pick<PrismaClient, '$transaction'>;

    await expect(
      runAtomicRtmTransaction(prisma, (tx, enqueueEvent) =>
        executeRtmDecisionWithPostCommitEvents(
          tx,
          mockAuth,
          auctionId,
          auctionPlayerId,
          { kind: 'DECLINE', actorTeamId: teamA, expectedRevision: 0 },
          {
            authorize: vi.fn().mockResolvedValue({}),
            loadOrigin: vi.fn().mockResolvedValue(mockLoadedOrigin),
            advanceDecision: vi.fn(async (_tx, _auth, _loaded, _pid, _cmd, afterSettlement) => {
              await afterSettlement(_tx, {
                auctionId,
                auctionPlayerId,
                winningTeamId: teamB,
                price: '10.00',
                decision: resolvedDecision,
              });
              return { decision: resolvedDecision, settlement: null };
            }),
            afterSettlement: vi.fn().mockRejectedValue(new Error('queue update failed')),
            enqueueEvent,
            publishEvent: e => published.push(e),
          },
        ),
      ),
    ).rejects.toThrow('queue update failed');

    expect(published).toEqual([]);
  });

  it('delegates expiry to the existing system-only processor and emits only post-commit', async () => {
    const published: RtmRealtimeEvent[] = [];
    const collector = createPostCommitEventCollector();
    const processExpired = vi.fn().mockResolvedValue({
      kind: 'SETTLED_EXPIRED' as const,
      decision: { ...resolvedDecision, outcome: 'FORMER_TEAM_EXPIRED' as const },
      settlement: {
        auctionId,
        auctionPlayerId,
        winningTeamId: teamB,
        price: '10.00',
        decision: { ...resolvedDecision, outcome: 'FORMER_TEAM_EXPIRED' as const },
      },
    });

    const outcome = await processExpiredRtmWithPostCommitEvents(
      makeTx(),
      auctionId,
      auctionPlayerId,
      {
        processExpired,
        afterSettlement: vi.fn().mockResolvedValue(undefined),
        enqueueEvent: collector.enqueue,
        publishEvent: e => published.push(e),
      },
    );

    expect(processExpired).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe('SETTLED_EXPIRED');
    expect(published).toEqual([]);

    collector.flush();
    expect(published).toHaveLength(1);
    expect(published[0]?.kind).toBe('RTM_SETTLED_EXPIRED');
  });
});

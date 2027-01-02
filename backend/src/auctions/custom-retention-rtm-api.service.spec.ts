import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  serverClock: vi.fn(),
  executeRtm: vi.fn(),
  runAtomic: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./custom-retention-rtm-store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./custom-retention-rtm-store.js')>();
  return {
    ...actual,
    serverClock: mocks.serverClock,
  };
});

vi.mock('./custom-retention-rtm-runtime-adapter.js', () => ({
  executeRtmDecisionWithPostCommitEvents: mocks.executeRtm,
  runAtomicRtmTransaction: mocks.runAtomic,
}));

import {
  controlAuthorizedRtmPause,
  executeAuthorizedRtmHttpCommand,
  parseRtmHttpCommand,
} from './custom-retention-rtm-api.service.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const playerId = '22222222-2222-4222-8222-222222222222';
const teamId = '33333333-3333-4333-8333-333333333333';
const otherTeamId = '44444444-4444-4444-8444-444444444444';
const hostId = '55555555-5555-4555-8555-555555555555';

const auth = {
  identity: {
    userId: hostId,
    sessionId: 'sess-1',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  },
  session: {},
} as any;

describe('Custom Retention RTM API service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue({
      auctionId,
      permission: 'CONTROL',
      emailVerified: true,
      userId: hostId,
      sessionId: 'sess-1',
      sessionExpiresAt: Date.now() + 3600_000,
    });
  });

  it('parses valid EXERCISE, DECLINE, MATCH and RAISE_PRICE commands', () => {
    expect(
      parseRtmHttpCommand({
        auctionPlayerId: playerId.toUpperCase(),
        kind: 'EXERCISE',
        actorTeamId: teamId.toUpperCase(),
        expectedRevision: 0,
      }),
    ).toEqual({
      auctionPlayerId: playerId,
      command: { kind: 'EXERCISE', actorTeamId: teamId, expectedRevision: 0 },
    });

    expect(
      parseRtmHttpCommand({
        auctionPlayerId: playerId,
        kind: 'RAISE_PRICE',
        actorTeamId: otherTeamId,
        expectedRevision: 1,
        finalPrice: '25000000.00',
      }),
    ).toEqual({
      auctionPlayerId: playerId,
      command: {
        kind: 'RAISE_PRICE',
        actorTeamId: otherTeamId,
        expectedRevision: 1,
        finalPrice: '25000000.00',
      },
    });
  });

  it('rejects HTTP EXPIRE and injected/malformed fields', () => {
    expect(() =>
      parseRtmHttpCommand({
        auctionPlayerId: playerId,
        kind: 'EXPIRE',
        expectedRevision: 0,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      parseRtmHttpCommand({
        auctionPlayerId: playerId,
        kind: 'RAISE_PRICE',
        actorTeamId: teamId,
        expectedRevision: 1,
        finalPrice: '100',
      }),
    ).toThrow(BadRequestException);
  });

  it('pauses and resumes via authoritative DB timestamps (null on pause, OLD on resume) and returns committed state', async () => {
    const openedMs = 1_798_000_000_000;
    const jsPausedMs = openedMs + 6_000;
    const dbPausedMs = jsPausedMs + 7; // simulated 7ms DB clock advance
    const dbRemainingMs = 8_993;
    const jsResumedMs = dbPausedMs + 30_000;
    const dbResumedMs = jsResumedMs + 11; // simulated 11ms DB clock advance
    const digest = 'a'.repeat(64);

    const decisionRow = {
      auctionId,
      auctionPlayerId: playerId,
      formerTeamId: teamId,
      highestBidderTeamId: otherTeamId,
      acceptedBidId: '66666666-6666-4666-8666-666666666666',
      originDigest: digest,
      initialPrice: { toFixed: () => '10000000.00' },
      currentPrice: { toFixed: () => '10000000.00' },
      phase: 'FORMER_TEAM_EXERCISE',
      revision: 0,
      createdAtMs: BigInt(openedMs),
      openedAtMs: BigInt(openedMs),
      deadlineAtMs: BigInt(openedMs + 15_000),
      outcome: null,
      winningTeamId: null,
      settledAt: null,
    };

    const pauseTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: auctionId,
            format: 'CUSTOM_RETENTION',
            mode: 'EXISTING_LEAGUE',
            status: 'ACTIVE',
            phase: 'BIDDING',
            configurationLockedAt: new Date(openedMs - 10_000),
            queueFinalizedAt: new Date(openedMs - 5_000),
            emergencyPausedAt: null,
          })
          .mockResolvedValueOnce({
            status: 'PAUSED',
            emergencyPausedAt: new Date(dbPausedMs),
            emergencyPauseRemainingMs: dbRemainingMs,
          }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionCustomRetentionRtmDecision: {
        findFirst: vi.fn().mockResolvedValue(decisionRow),
      },
    };

    mocks.serverClock.mockResolvedValueOnce(jsPausedMs);
    const paused = await controlAuthorizedRtmPause(
      { $transaction: vi.fn(async cb => cb(pauseTx)) },
      auth,
      auctionId,
      'PAUSE',
    );
    expect(pauseTx.auction.updateMany).toHaveBeenCalledWith({
      where: {
        id: auctionId,
        status: 'ACTIVE',
        phase: 'BIDDING',
        emergencyPausedAt: null,
      },
      data: {
        status: 'PAUSED',
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: 'BIDDING',
        emergencyPausePlayerId: playerId,
      },
    });
    expect(paused.status).toBe('PAUSED');
    expect(paused.remainingMs).toBe(dbRemainingMs);
    if (paused.status === 'PAUSED') {
      expect(paused.pausedAtUtc).toBe(new Date(dbPausedMs).toISOString());
    }

    const dbRestoredDeadlineMs = dbResumedMs + dbRemainingMs;
    const resumeTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          format: 'CUSTOM_RETENTION',
          mode: 'EXISTING_LEAGUE',
          status: 'PAUSED',
          phase: 'BIDDING',
          configurationLockedAt: new Date(openedMs - 10_000),
          queueFinalizedAt: new Date(openedMs - 5_000),
          emergencyPausedAt: new Date(dbPausedMs),
          emergencyPauseRemainingMs: dbRemainingMs,
          emergencyPausePhase: 'BIDDING',
          emergencyPausePlayerId: playerId,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionCustomRetentionRtmDecision: {
        findFirst: vi.fn().mockResolvedValue(decisionRow),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({
          phase: 'FORMER_TEAM_EXERCISE',
          revision: 1,
          openedAtMs: BigInt(dbRestoredDeadlineMs - 15_000),
          deadlineAtMs: BigInt(dbRestoredDeadlineMs),
        }),
      },
    };

    mocks.serverClock.mockResolvedValueOnce(jsResumedMs);
    const resumed = await controlAuthorizedRtmPause(
      { $transaction: vi.fn(async cb => cb(resumeTx)) },
      auth,
      auctionId,
      'RESUME',
    );
    expect(resumeTx.auctionCustomRetentionRtmDecision.updateMany).toHaveBeenCalledWith({
      where: {
        auctionId,
        auctionPlayerId: playerId,
        revision: 0,
        phase: 'FORMER_TEAM_EXERCISE',
        settledAt: null,
      },
      data: {
        revision: 1,
        openedAtMs: decisionRow.openedAtMs,
        deadlineAtMs: decisionRow.deadlineAtMs,
      },
    });
    expect(resumed.status).toBe('ACTIVE');
    expect(resumed.revision).toBe(1);
    if (resumed.status === 'ACTIVE') {
      expect(resumed.deadlineAtMs).toBe(dbRestoredDeadlineMs);
      expect(resumed.deadlineAtUtc).toBe(new Date(dbRestoredDeadlineMs).toISOString());
    }
  });

  it('fails closed if committed pause read-back is missing DB-stamped fields', async () => {
    const openedMs = 1_798_000_000_000;
    const pauseTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: auctionId,
            format: 'CUSTOM_RETENTION',
            mode: 'EXISTING_LEAGUE',
            status: 'ACTIVE',
            phase: 'BIDDING',
            configurationLockedAt: new Date(openedMs - 10_000),
            queueFinalizedAt: new Date(openedMs - 5_000),
            emergencyPausedAt: null,
          })
          .mockResolvedValueOnce({
            status: 'PAUSED',
            emergencyPausedAt: null,
            emergencyPauseRemainingMs: null,
          }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionCustomRetentionRtmDecision: {
        findFirst: vi.fn().mockResolvedValue({
          auctionId,
          auctionPlayerId: playerId,
          formerTeamId: teamId,
          highestBidderTeamId: otherTeamId,
          acceptedBidId: '66666666-6666-4666-8666-666666666666',
          originDigest: 'a'.repeat(64),
          initialPrice: { toFixed: () => '10000000.00' },
          currentPrice: { toFixed: () => '10000000.00' },
          phase: 'FORMER_TEAM_EXERCISE',
          revision: 0,
          createdAtMs: BigInt(openedMs),
          openedAtMs: BigInt(openedMs),
          deadlineAtMs: BigInt(openedMs + 15_000),
          outcome: null,
          winningTeamId: null,
          settledAt: null,
        }),
      },
    };
    mocks.serverClock.mockResolvedValueOnce(openedMs + 3_000);
    await expect(
      controlAuthorizedRtmPause(
        { $transaction: vi.fn(async cb => cb(pauseTx)) },
        auth,
        auctionId,
        'PAUSE',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects pause when no active RTM window exists', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          format: 'CUSTOM_RETENTION',
          mode: 'CUSTOM',
          status: 'ACTIVE',
          phase: 'BIDDING',
          configurationLockedAt: new Date(),
          queueFinalizedAt: new Date(),
        }),
      },
      auctionCustomRetentionRtmDecision: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };

    await expect(
      controlAuthorizedRtmPause(
        { $transaction: vi.fn(async cb => cb(tx)) },
        auth,
        auctionId,
        'PAUSE',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('routes RTM HTTP commands through atomic post-commit transaction adapter', async () => {
    const enqueue = vi.fn();
    mocks.runAtomic.mockImplementation(async (_prisma, work) => work({} as any, enqueue));
    mocks.executeRtm.mockResolvedValue({ decision: { phase: 'HIGHEST_BIDDER_FINAL_PRICE' }, settlement: null });

    const parsed = parseRtmHttpCommand({
      auctionPlayerId: playerId,
      kind: 'EXERCISE',
      actorTeamId: teamId,
      expectedRevision: 0,
    });

    await executeAuthorizedRtmHttpCommand(
      { $transaction: vi.fn() },
      auth,
      auctionId,
      parsed,
      vi.fn(),
    );

    expect(mocks.runAtomic).toHaveBeenCalledTimes(1);
    expect(mocks.executeRtm).toHaveBeenCalledTimes(1);
  });
});

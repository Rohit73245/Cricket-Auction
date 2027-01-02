import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

import {
  inspectRetentionQueueFinalizationReadiness,
  projectRtmPauseAndRecovery,
} from './custom-retention-runtime-integration.js';
import type { RtmDecisionState } from './custom-retention-rtm-decision.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const playerId = '22222222-2222-4222-8222-222222222222';
const teamA = '33333333-3333-4333-8333-333333333333';
const teamB = '44444444-4444-4444-8444-444444444444';

const decision: RtmDecisionState = Object.freeze({
  auctionId,
  auctionPlayerId: playerId,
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

describe('Custom Retention pause/resume projection', () => {
  it('projects active unpaused RTM decision as pausable with remaining time', () => {
    const view = projectRtmPauseAndRecovery({
      auction: {
        id: auctionId,
        status: 'ACTIVE',
        phase: 'BIDDING',
        emergencyPausedAt: null,
        emergencyPauseRemainingMs: null,
        emergencyPausePhase: null,
        emergencyPausePlayerId: null,
      },
      livePlayerId: playerId,
      decision,
      nowMs: 1_005_000,
    });

    expect(view).toMatchObject({
      paused: false,
      remainingMs: 10_000,
      deadlineAtMs: 1_015_000,
      expired: false,
      canPause: true,
      canResume: false,
      previewRestoredRevision: null,
      previewRestoredDeadlineAtMs: null,
    });
  });

  it('projects paused RTM decision with exact preserved remainingMs and previewed resume deadline', () => {
    const view = projectRtmPauseAndRecovery({
      auction: {
        id: auctionId,
        status: 'PAUSED',
        phase: 'BIDDING',
        emergencyPausedAt: new Date(1_006_000),
        emergencyPauseRemainingMs: 9_000,
        emergencyPausePhase: 'BIDDING',
        emergencyPausePlayerId: playerId,
      },
      livePlayerId: playerId,
      decision,
      nowMs: 1_040_000,
    });

    expect(view).toMatchObject({
      paused: true,
      remainingMs: 9_000,
      deadlineAtMs: null,
      expired: false,
      canPause: false,
      canResume: true,
      previewRestoredRevision: 1,
      previewRestoredDeadlineAtMs: 1_049_000,
    });
  });
});

describe('Retention queue finalization readiness planner', () => {
  const lockedAt = new Date('2027-01-01T12:00:00.000Z');

  function makeTx(overrides: {
    format?: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION';
    mode?: 'EXISTING_LEAGUE' | 'CUSTOM';
    queueMode?: 'ALL_PLAYERS' | 'SET_WISE';
    ownerUserId?: string | null;
    queueOrder?: number;
    outstandingRtm?: number;
  } = {}) {
    return {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          format: overrides.format ?? 'CUSTOM_RETENTION',
          mode: overrides.mode ?? 'CUSTOM',
          status: 'DRAFT',
          phase: 'IDLE',
          queueMode: overrides.queueMode ?? 'SET_WISE',
          configurationLockedAt: lockedAt,
          queueFinalizedAt: null,
        }),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: teamA,
            retentionInitializedAt: lockedAt,
            ownerUserId: overrides.ownerUserId === undefined ? 'owner-a' : overrides.ownerUserId,
          },
          {
            id: teamB,
            retentionInitializedAt: lockedAt,
            ownerUserId: 'owner-b',
          },
        ]),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: playerId,
            queueOrder: overrides.queueOrder ?? 1,
            status: 'QUEUED',
            setNumber: 1,
            setCode: 'S1',
            teamId: null,
            soldPrice: null,
          },
        ]),
      },
      auctionCustomRetentionRtmDecision: {
        count: vi.fn().mockResolvedValue(overrides.outstandingRtm ?? 0),
      },
    } as unknown as Prisma.TransactionClient;
  }

  it('approves initialized CUSTOM_RETENTION and OFFICIAL_RETENTION drafts for queue finalization', async () => {
    const customReport = await inspectRetentionQueueFinalizationReadiness(
      makeTx(),
      auctionId,
    );
    expect(customReport).toEqual({
      auctionId,
      format: 'CUSTOM_RETENTION',
      mode: 'CUSTOM',
      queueMode: 'SET_WISE',
      participatingTeamCount: 2,
      queuedPlayerCount: 1,
      setCount: 1,
      readyToFinalizeQueue: true,
    });

    const officialReport = await inspectRetentionQueueFinalizationReadiness(
      makeTx({ format: 'OFFICIAL_RETENTION', mode: 'EXISTING_LEAGUE', ownerUserId: null }),
      auctionId,
    );
    expect(officialReport.readyToFinalizeQueue).toBe(true);
  });

  it('rejects Custom Retention team without accepted owner, non-contiguous queue, or outstanding RTM', async () => {
    await expect(
      inspectRetentionQueueFinalizationReadiness(
        makeTx({ ownerUserId: null }),
        auctionId,
      ),
    ).rejects.toThrow(/accepted owner/);

    await expect(
      inspectRetentionQueueFinalizationReadiness(
        makeTx({ queueOrder: 2 }),
        auctionId,
      ),
    ).rejects.toThrow(/queue ordering/);

    await expect(
      inspectRetentionQueueFinalizationReadiness(
        makeTx({ outstandingRtm: 1 }),
        auctionId,
      ),
    ).rejects.toThrow(/outstanding RTM/);
  });
});

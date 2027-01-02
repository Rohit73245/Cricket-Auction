import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  decodeStoredRtmDecision,
  serverClock,
  type RtmStoreCommand,
} from './custom-retention-rtm-store.js';

import {
  captureRtmPause,
  restoreRtmPause,
} from './custom-retention-rtm-pause.policy.js';

import {
  projectRtmPauseAndRecovery,
} from './custom-retention-runtime-integration.js';

import {
  executeRtmDecisionWithPostCommitEvents,
  runAtomicRtmTransaction,
  type RtmEventPublisher,
} from './custom-retention-rtm-runtime-adapter.js';

import {
  resolveFullyCustomisedLiveRules,
} from './fully-customised-live-rules.js';

import type {
  RtmSettlementContinuation,
} from './custom-retention-rtm-settlement.js';

import {
  RTM_WINDOW_MS,
} from './custom-retention-rtm-decision.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function assertUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length !== 36 || !UUID.test(value)) {
    throw new BadRequestException(`Invalid ${label}.`);
  }
  return value.toLowerCase();
}

function assertFreshActor(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  auctionId: string,
): void {
  const now = Date.now();
  if (
    actor.auctionId !== auctionId ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException('RTM session authority expired or invalid.');
  }
}

function exactObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid RTM command request.');
  }
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== keys.length ||
    !keys.every(key => Object.hasOwn(row, key))
  ) {
    throw new BadRequestException('Unexpected RTM command fields.');
  }
  return row;
}

export interface ParsedRtmHttpCommand {
  readonly auctionPlayerId: string;
  readonly command: Exclude<RtmStoreCommand, { kind: 'EXPIRE' }>;
}

/**
 * Parses and strictly validates an authenticated team RTM command from HTTP.
 * `EXPIRE` is strictly forbidden on HTTP and remains system-only.
 */
export function parseRtmHttpCommand(body: unknown): ParsedRtmHttpCommand {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Invalid RTM decision payload.');
  }

  const raw = body as Record<string, unknown>;
  const kind = raw.kind;

  if (kind === 'RAISE_PRICE') {
    const row = exactObject(body, [
      'auctionPlayerId',
      'kind',
      'actorTeamId',
      'expectedRevision',
      'finalPrice',
    ]);
    if (
      typeof row.expectedRevision !== 'number' ||
      !Number.isSafeInteger(row.expectedRevision) ||
      row.expectedRevision < 0 ||
      typeof row.finalPrice !== 'string' ||
      !DECIMAL.test(row.finalPrice)
    ) {
      throw new BadRequestException('Invalid RTM raise-price command.');
    }
    return Object.freeze({
      auctionPlayerId: assertUuid(row.auctionPlayerId, 'auctionPlayerId'),
      command: Object.freeze({
        kind: 'RAISE_PRICE' as const,
        actorTeamId: assertUuid(row.actorTeamId, 'actorTeamId'),
        expectedRevision: row.expectedRevision,
        finalPrice: row.finalPrice,
      }),
    });
  }

  if (kind === 'EXERCISE' || kind === 'DECLINE' || kind === 'MATCH') {
    const row = exactObject(body, [
      'auctionPlayerId',
      'kind',
      'actorTeamId',
      'expectedRevision',
    ]);
    if (
      typeof row.expectedRevision !== 'number' ||
      !Number.isSafeInteger(row.expectedRevision) ||
      row.expectedRevision < 0
    ) {
      throw new BadRequestException('Invalid RTM decision revision.');
    }
    return Object.freeze({
      auctionPlayerId: assertUuid(row.auctionPlayerId, 'auctionPlayerId'),
      command: Object.freeze({
        kind,
        actorTeamId: assertUuid(row.actorTeamId, 'actorTeamId'),
        expectedRevision: row.expectedRevision,
      }),
    });
  }

  throw new BadRequestException('Unsupported RTM decision kind.');
}

/**
 * Shared continuation that advances the live auction after an atomic RTM
 * settlement inside the same transaction (without publishing realtime events
 * before commit).
 */
export const advanceQueueAfterRtmSettlement: RtmSettlementContinuation = async (
  tx: Prisma.TransactionClient,
  settled,
) => {
  const auction = await tx.auction.findUnique({
    where: { id: settled.auctionId },
    select: {
      id: true,
      queueMode: true,
      currentSetNumber: true,
    },
  });

  if (!auction || auction.id !== settled.auctionId) {
    throw new ConflictException('Auction unavailable after RTM settlement.');
  }

  const nextQueued = await tx.auctionPlayer.findFirst({
    where: {
      auctionId: settled.auctionId,
      status: 'QUEUED',
    },
    orderBy: { queueOrder: 'asc' },
    select: {
      id: true,
      setNumber: true,
    },
  });

  if (!nextQueued) {
    const nowMs = await serverClock(tx);
    const reviewStart = new Date(nowMs);
    const reviewEnd = new Date(nowMs + 60_000);
    await tx.auction.update({
      where: { id: settled.auctionId },
      data: {
        phase: 'FINAL_REVIEW',
        finalReviewStartedAt: reviewStart,
        finalReviewEndsAt: reviewEnd,
      },
    });
    return;
  }

  if (
    auction.queueMode === 'SET_WISE' &&
    nextQueued.setNumber !== null &&
    nextQueued.setNumber !== auction.currentSetNumber
  ) {
    const nowMs = await serverClock(tx);
    const prepEnd = new Date(nowMs + 60_000);
    await tx.auction.update({
      where: { id: settled.auctionId },
      data: {
        phase: 'SET_PREPARATION',
        currentSetNumber: nextQueued.setNumber,
        preparationEndsAt: prepEnd,
      },
    });
  }
};

/**
 * Read-only authenticated RTM state recovery view for both Custom Retention
 * modes. Exposes no private credentials, emails, tokens, or internal secrets.
 */
export async function readAuthorizedRtmState(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  const normalizedId = assertUuid(auctionId, 'auctionId');

  return prisma.$transaction(
    async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await authorizeAuctionTransaction(tx, authenticated, {
        auctionId: normalizedId,
        permission: 'WATCH',
      });
      assertFreshActor(authenticated, actor, normalizedId);

      const auction = await tx.auction.findUnique({
        where: { id: normalizedId },
        select: {
          id: true,
          format: true,
          mode: true,
          status: true,
          phase: true,
          emergencyPausedAt: true,
          emergencyPauseRemainingMs: true,
          emergencyPausePhase: true,
          emergencyPausePlayerId: true,
        },
      });

      if (
        !auction ||
        auction.format !== 'CUSTOM_RETENTION' ||
        (auction.mode !== 'EXISTING_LEAGUE' && auction.mode !== 'CUSTOM')
      ) {
        throw new ConflictException('RTM state is only available for Custom Retention auctions.');
      }

      const [teams, latestDecision, livePlayer] = await Promise.all([
        tx.auctionTeam.findMany({
          where: { auctionId: normalizedId },
          select: {
            id: true,
            teamCode: true,
            teamName: true,
            ownerUserId: true,
            remainingPurse: true,
          },
        }),
        tx.auctionCustomRetentionRtmDecision.findFirst({
          where: { auctionId: normalizedId },
          orderBy: [{ settledAt: 'asc' }, { openedAtMs: 'desc' }],
        }),
        tx.auctionPlayer.findFirst({
          where: { auctionId: normalizedId, status: 'LIVE' },
          select: { id: true, playerId: true, player: { select: { name: true } } },
        }),
      ]);

      const isHost = actor.userId === (
        await tx.auction.findUnique({
          where: { id: normalizedId },
          select: { hostUserId: true },
        })
      )?.hostUserId;
      const isParticipant = teams.some(t => t.ownerUserId === actor.userId);
      if (!isHost && !isParticipant) {
        throw new ForbiddenException('Not authorized to view this auction RTM state.');
      }

      const nowMs = await serverClock(tx);
      const serverTimeUtc = new Date(nowMs).toISOString();

      if (!latestDecision) {
        return Object.freeze({
          auctionId: normalizedId,
          status: auction.status,
          phase: auction.phase,
          serverTimeUtc,
          activeDecision: null,
        });
      }

      const decoded = decodeStoredRtmDecision(latestDecision);
      const teamById = new Map(teams.map(t => [t.id, t]));
      const former = teamById.get(decoded.formerTeamId);
      const bidder = teamById.get(decoded.highestBidderTeamId);

      if (decoded.phase === 'RESOLVED') {
        assertFreshActor(authenticated, actor, normalizedId);
        return Object.freeze({
          auctionId: normalizedId,
          status: auction.status,
          phase: auction.phase,
          serverTimeUtc,
          activeDecision: Object.freeze({
            auctionPlayerId: decoded.auctionPlayerId,
            playerName: livePlayer?.id === decoded.auctionPlayerId ? livePlayer.player.name : null,
            phase: decoded.phase,
            revision: decoded.revision,
            formerTeamId: decoded.formerTeamId,
            formerTeamCode: former?.teamCode ?? null,
            formerTeamName: former?.teamName ?? null,
            highestBidderTeamId: decoded.highestBidderTeamId,
            highestBidderTeamCode: bidder?.teamCode ?? null,
            highestBidderTeamName: bidder?.teamName ?? null,
            initialPrice: decoded.initialPrice,
            currentPrice: decoded.currentPrice,
            paused: false,
            remainingMs: 0,
            deadlineAtMs: null,
            deadlineAtUtc: null,
            expired: false,
            outcome: decoded.outcome,
            winningTeamId: decoded.winningTeamId,
            settledAtUtc: latestDecision.settledAt?.toISOString() ?? null,
            canActAsFormerTeam: false,
            canActAsHighestBidder: false,
          }),
        });
      }

      if (!livePlayer || livePlayer.id !== decoded.auctionPlayerId) {
        throw new ConflictException('Active RTM decision does not match live player.');
      }

      const projection = projectRtmPauseAndRecovery({
        auction,
        livePlayerId: livePlayer.id,
        decision: decoded,
        nowMs,
      });

      assertFreshActor(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        status: auction.status,
        phase: auction.phase,
        serverTimeUtc,
        activeDecision: Object.freeze({
          auctionPlayerId: projection.auctionPlayerId,
          playerName: livePlayer.player.name,
          phase: projection.phase,
          revision: projection.revision,
          formerTeamId: projection.formerTeamId,
          formerTeamCode: former?.teamCode ?? null,
          formerTeamName: former?.teamName ?? null,
          highestBidderTeamId: projection.highestBidderTeamId,
          highestBidderTeamCode: bidder?.teamCode ?? null,
          highestBidderTeamName: bidder?.teamName ?? null,
          initialPrice: decoded.initialPrice,
          currentPrice: projection.currentPrice,
          paused: projection.paused,
          remainingMs: projection.remainingMs,
          deadlineAtMs: projection.deadlineAtMs,
          deadlineAtUtc:
            projection.deadlineAtMs === null
              ? null
              : new Date(projection.deadlineAtMs).toISOString(),
          expired: projection.expired,
          outcome: null,
          winningTeamId: null,
          settledAtUtc: null,
          canActAsFormerTeam:
            !projection.paused &&
            !projection.expired &&
            former?.ownerUserId === actor.userId &&
            (projection.phase === 'FORMER_TEAM_EXERCISE' ||
              projection.phase === 'FORMER_TEAM_MATCH'),
          canActAsHighestBidder:
            !projection.paused &&
            !projection.expired &&
            bidder?.ownerUserId === actor.userId &&
            projection.phase === 'HIGHEST_BIDDER_FINAL_PRICE',
        }),
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    },
  );
}

/**
 * Authenticated RTM command endpoint handler (both Custom Retention modes).
 * Realtime events are strictly published ONLY after transaction commit.
 */
export async function executeAuthorizedRtmHttpCommand(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  parsed: ParsedRtmHttpCommand,
  publishEvent?: RtmEventPublisher,
  afterSettlement: RtmSettlementContinuation = advanceQueueAfterRtmSettlement,
) {
  const normalizedId = assertUuid(auctionId, 'auctionId');

  return runAtomicRtmTransaction(prisma, async (tx, enqueueEvent) => {
    return executeRtmDecisionWithPostCommitEvents(
      tx,
      authenticated,
      normalizedId,
      parsed.auctionPlayerId,
      parsed.command,
      {
        loadCustomRules: resolveFullyCustomisedLiveRules,
        afterSettlement,
        enqueueEvent,
        publishEvent,
      },
    );
  });
}

/**
 * Host-authorized emergency pause/resume during an active RTM decision window.
 *
 * Uses floor-based PostgreSQL millisecond clock (`serverClock`), preserves
 * exact remaining duration (<= 15000 ms), and keeps parent + child updates
 * strictly inside one Serializable transaction.
 *
 * NOTE: Runtime execution against PostgreSQL requires the authorized
 * transition-proof trigger migration approved by the project owner.
 */
export async function controlAuthorizedRtmPause(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  action: 'PAUSE' | 'RESUME',
) {
  const normalizedId = assertUuid(auctionId, 'auctionId');

  return prisma.$transaction(
    async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

      const actor = await authorizeAuctionTransaction(tx, authenticated, {
        auctionId: normalizedId,
        permission: 'CONTROL',
      });
      assertFreshActor(authenticated, actor, normalizedId);

      const auction = await tx.auction.findUnique({
        where: { id: normalizedId },
      });

      if (
        !auction ||
        auction.format !== 'CUSTOM_RETENTION' ||
        (auction.mode !== 'EXISTING_LEAGUE' && auction.mode !== 'CUSTOM') ||
        auction.phase !== 'BIDDING' ||
        auction.configurationLockedAt === null ||
        auction.queueFinalizedAt === null
      ) {
        throw new ConflictException('Auction is not eligible for RTM emergency pause.');
      }

      const decisionRow = await tx.auctionCustomRetentionRtmDecision.findFirst({
        where: {
          auctionId: normalizedId,
          settledAt: null,
          phase: {
            in: [
              'FORMER_TEAM_EXERCISE',
              'HIGHEST_BIDDER_FINAL_PRICE',
              'FORMER_TEAM_MATCH',
            ],
          },
        },
      });

      if (!decisionRow) {
        throw new ConflictException('No active RTM decision window to pause or resume.');
      }

      const decision = decodeStoredRtmDecision(decisionRow);
      const nowMs = await serverClock(tx);

      if (action === 'PAUSE') {
        if (auction.status !== 'ACTIVE' || auction.emergencyPausedAt !== null) {
          throw new ConflictException('Auction is not active and unpaused.');
        }

        const frozen = captureRtmPause(decision, nowMs);
        if (frozen.remainingMs <= 0 || frozen.remainingMs > RTM_WINDOW_MS) {
          throw new ConflictException('Invalid remaining RTM duration.');
        }

        const updated = await tx.auction.updateMany({
          where: {
            id: normalizedId,
            status: 'ACTIVE',
            phase: 'BIDDING',
            emergencyPausedAt: null,
          },
          data: {
            status: 'PAUSED',
            // Let DB trigger stamp authoritative clock_timestamp() and derived remaining ms.
            emergencyPausedAt: null,
            emergencyPauseRemainingMs: null,
            emergencyPausePhase: 'BIDDING',
            emergencyPausePlayerId: decision.auctionPlayerId,
          },
        });

        if (updated.count !== 1) {
          throw new ConflictException('Concurrent pause state change rejected.');
        }

        const committedAuction = await tx.auction.findUnique({
          where: { id: normalizedId },
          select: {
            status: true,
            emergencyPausedAt: true,
            emergencyPauseRemainingMs: true,
          },
        });

        if (
          !committedAuction ||
          committedAuction.status !== 'PAUSED' ||
          committedAuction.emergencyPausedAt === null ||
          committedAuction.emergencyPauseRemainingMs === null ||
          committedAuction.emergencyPauseRemainingMs <= 0 ||
          committedAuction.emergencyPauseRemainingMs > RTM_WINDOW_MS
        ) {
          throw new ConflictException('Committed RTM pause state is invalid.');
        }

        assertFreshActor(authenticated, actor, normalizedId);

        return Object.freeze({
          auctionId: normalizedId,
          auctionPlayerId: decision.auctionPlayerId,
          status: 'PAUSED' as const,
          phase: decision.phase,
          revision: decision.revision,
          remainingMs: committedAuction.emergencyPauseRemainingMs,
          pausedAtUtc: committedAuction.emergencyPausedAt.toISOString(),
        });
      }

      if (
        auction.status !== 'PAUSED' ||
        auction.emergencyPausedAt === null ||
        auction.emergencyPauseRemainingMs === null ||
        auction.emergencyPausePhase !== 'BIDDING' ||
        auction.emergencyPausePlayerId !== decision.auctionPlayerId
      ) {
        throw new ConflictException('Auction is not paused on this RTM decision.');
      }

      const restored = restoreRtmPause(
        decision,
        {
          auctionId: normalizedId,
          auctionPlayerId: decision.auctionPlayerId,
          phase: decision.phase,
          revision: decision.revision,
          pausedAtMs: auction.emergencyPausedAt.getTime(),
          remainingMs: auction.emergencyPauseRemainingMs,
        },
        nowMs,
      );

      const updatedAuction = await tx.auction.updateMany({
        where: {
          id: normalizedId,
          status: 'PAUSED',
          phase: 'BIDDING',
          emergencyPausedAt: auction.emergencyPausedAt,
          emergencyPauseRemainingMs: auction.emergencyPauseRemainingMs,
          emergencyPausePlayerId: decision.auctionPlayerId,
        },
        data: {
          status: 'ACTIVE',
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
        },
      });

      if (updatedAuction.count !== 1) {
        throw new ConflictException('Concurrent resume state change rejected.');
      }

      const updatedDecision =
        await tx.auctionCustomRetentionRtmDecision.updateMany({
          where: {
            auctionId: normalizedId,
            auctionPlayerId: decision.auctionPlayerId,
            revision: decision.revision,
            phase: decision.phase,
            settledAt: null,
          },
          data: {
            revision: restored.revision,
            // Pass OLD timestamps so DB trigger derives exact unified resume clock from proof.
            openedAtMs: decisionRow.openedAtMs,
            deadlineAtMs: decisionRow.deadlineAtMs,
          },
        });

      if (updatedDecision.count !== 1) {
        throw new ConflictException('Concurrent RTM decision change rejected.');
      }

      const committedDecision =
        await tx.auctionCustomRetentionRtmDecision.findUnique({
          where: {
            auctionId_auctionPlayerId: {
              auctionId: normalizedId,
              auctionPlayerId: decision.auctionPlayerId,
            },
          },
          select: {
            phase: true,
            revision: true,
            openedAtMs: true,
            deadlineAtMs: true,
          },
        });

      if (
        !committedDecision ||
        committedDecision.phase !== decision.phase ||
        committedDecision.revision !== restored.revision ||
        committedDecision.deadlineAtMs === null
      ) {
        throw new ConflictException('Committed RTM resume state is invalid.');
      }

      const committedDeadlineAtMs = Number(committedDecision.deadlineAtMs);
      if (!Number.isSafeInteger(committedDeadlineAtMs)) {
        throw new ConflictException('Committed RTM deadline is out of safe range.');
      }

      assertFreshActor(authenticated, actor, normalizedId);

      return Object.freeze({
        auctionId: normalizedId,
        auctionPlayerId: restored.auctionPlayerId,
        status: 'ACTIVE' as const,
        phase: restored.phase,
        revision: committedDecision.revision,
        remainingMs: auction.emergencyPauseRemainingMs,
        deadlineAtMs: committedDeadlineAtMs,
        deadlineAtUtc: new Date(committedDeadlineAtMs).toISOString(),
      });
    },
    {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    },
  );
}

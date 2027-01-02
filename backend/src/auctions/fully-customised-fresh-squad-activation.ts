import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  resolveFullyCustomisedFreshSquadLiveRules,
} from './fully-customised-live-rules.js';

import {
  buildFreshSquadActivationTransition,
} from './fresh-squad-activation-transition.js';

function conflict(message: string): never {
  throw new ConflictException(message);
}

/**
 * Internal activation boundary.
 * Public routing remains disabled pending runtime verification.
 */
export async function activateAuthorizedCustomFreshSquadAuction(
  prisma: Pick<PrismaClient, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      { auctionId, permission: 'START' },
    );

    const id = actor.auctionId;

    const assertAuthority = () => {
      const now = Date.now();

      if (
        actor.permission !== 'START' ||
        actor.emailVerified !== true ||
        actor.userId !== authenticated.identity.userId ||
        actor.sessionId !== authenticated.identity.sessionId ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= now ||
        !Number.isSafeInteger(authenticated.identity.expiresAt) ||
        authenticated.identity.expiresAt <= Math.floor(now / 1000)
      ) {
        throw new ForbiddenException(
          'Custom Fresh Squad activation authority expired.',
        );
      }
    };

    assertAuthority();

    const auction = await tx.auction.findUnique({
      where: { id },
    });

    if (
      !auction ||
      auction.hostUserId !== actor.userId ||
      auction.mode !== 'CUSTOM' ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.configurationLockedAt === null ||
      auction.queueFinalizedAt === null ||
      auction.currentSetNumber !== null ||
      auction.preparationEndsAt !== null ||
      (
        auction.queueMode !== 'ALL_PLAYERS' &&
        auction.queueMode !== 'SET_WISE'
      )
    ) {
      conflict('Custom Fresh Squad auction is not ready.');
    }

    await resolveFullyCustomisedFreshSquadLiveRules(tx, id);

    const where = { auctionId: id };

    if (
      await tx.bid.count({ where }) !== 0 ||
      await tx.auctionRetainedPlayer.count({ where }) !== 0
    ) {
      conflict('Processed auction inventory cannot be activated.');
    }

    const teams = await tx.auctionTeam.findMany({ where });

    if (
      teams.length < 2 ||
      teams.some(team =>
        !team.remainingPurse.equals(team.totalPurse)
      )
    ) {
      conflict('Invalid starting team purses.');
    }

    // Reconcile the materialized inventory and team ownership
    // against the immutable initialization provenance.
    const provenance = await tx.$queryRaw<Array<{
      teamsMatch: boolean;
      playersMatch: boolean;
    }>>`
      SELECT
        (
          jsonb_array_length(p.payload->'teams') =
            (SELECT count(*) FROM public."AuctionTeam" t
             WHERE t."auctionId" = p."auctionId")
          AND NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(p.payload->'teams') v
            WHERE NOT EXISTS (
              SELECT 1 FROM public."AuctionTeam" t
              WHERE t."auctionId" = p."auctionId"
                AND t."teamCode" = v->>'teamCode'
                AND t."teamName" = v->>'teamName'
                AND t."ownerUserId"::text = v->>'ownerUserId'
                AND t."totalPurse" =
                  (v->>'totalPurse')::numeric
                AND t."remainingPurse" = t."totalPurse"
            )
          )
        ) AS "teamsMatch",
        (
          jsonb_array_length(p.payload->'inventory') =
            (SELECT count(*) FROM public."AuctionPlayer" ap
             WHERE ap."auctionId" = p."auctionId")
          AND NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(p.payload->'inventory') v
            WHERE NOT EXISTS (
              SELECT 1
              FROM public."AuctionPlayer" ap
              JOIN public."AuctionCustomFreshSquadInventoryIdentity" s
                ON s."playerId" = ap."playerId"
                AND s."auctionId" = ap."auctionId"
              WHERE ap."auctionId" = p."auctionId"
                AND ap."playerId"::text = v->>'playerId'
                AND ap."basePrice" =
                  (v->'source'->>'basePrice')::numeric
            )
          )
        ) AS "playersMatch"
      FROM public."AuctionCustomFreshSquadInitialization" p
      WHERE p."auctionId" = ${id}::uuid
      FOR SHARE OF p
    `;

    if (
      provenance.length !== 1 ||
      provenance[0]?.teamsMatch !== true ||
      provenance[0]?.playersMatch !== true
    ) {
      conflict('Custom Fresh initialization inventory mismatch.');
    }

    const players = await tx.auctionPlayer.findMany({
      where,
      orderBy: { queueOrder: 'asc' },
    });

    if (players.length === 0) {
      conflict('Missing finalized auction queue.');
    }

    const seen = new Set<string>();
    const setNames = new Map<number, string>();
    const usedSetNames = new Set<string>();

    let previousSet = 0;

    for (const [index, player] of players.entries()) {
      if (
        player.queueOrder !== index + 1 ||
        seen.has(player.playerId) ||
        player.status !== 'QUEUED' ||
        player.teamId !== null ||
        player.soldPrice !== null ||
        player.biddingStartedAt !== null ||
        player.biddingEndsAt !== null ||
        player.completedAt !== null ||
        player.officialSerial !== null
      ) {
        conflict('Invalid finalized Custom Fresh player state.');
      }

      seen.add(player.playerId);

      if (auction.queueMode === 'ALL_PLAYERS') {
        if (
          player.setNumber !== null ||
          player.setCode !== null ||
          player.setAssignmentSource !== null
        ) {
          conflict('Unexpected set metadata.');
        }
      } else {
        const number = player.setNumber;
        const name = player.setCode;

        if (
          number === null ||
          !Number.isSafeInteger(number) ||
          number <= 0 ||
          number < previousSet ||
          number > previousSet + 1 ||
          !name ||
          player.setAssignmentSource !== 'CUSTOM_HOST'
        ) {
          conflict('Invalid finalized custom set.');
        }

        const existingName = setNames.get(number);

        if (existingName !== undefined && existingName !== name) {
          conflict('Inconsistent custom set name.');
        }

        if (existingName === undefined) {
          const normalizedName = name.normalize('NFC').toLowerCase();

          if (usedSetNames.has(normalizedName)) {
            conflict('Duplicate custom set name.');
          }

          setNames.set(number, name);
          usedSetNames.add(normalizedName);
        }

        previousSet = number;
      }
    }

    const allocations =
      await tx.auctionPlayerAllocation.findMany({ where });

    const allocated = new Set(
      allocations.map(row => row.playerId),
    );

    if (
      allocations.length !== players.length ||
      allocated.size !== players.length ||
      allocations.some(row =>
        row.allocationType !== 'AUCTION_POOL' ||
        !seen.has(row.playerId)
      )
    ) {
      conflict('Custom Fresh allocation inventory mismatch.');
    }

    const first = players[0];

    if (!first) conflict('Missing first finalized player.');

    const transition = buildFreshSquadActivationTransition(
      auction.queueMode,
      first.setNumber,
      new Date(),
    );

    assertAuthority();

    // Enter ACTIVE/IDLE before creating a LIVE player.
    // Both changes remain inside the same transaction.
    const activated = await tx.auction.updateMany({
      where: {
        id,
        hostUserId: actor.userId,
        mode: 'CUSTOM',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        configurationLockedAt: auction.configurationLockedAt,
        queueFinalizedAt: auction.queueFinalizedAt,
      },
      data: { status: 'ACTIVE' },
    });

    if (activated.count !== 1) {
      conflict('Custom Fresh activation state changed.');
    }

    if (!transition.setWise) {
      const updated = await tx.auctionPlayer.updateMany({
        where: {
          id: first.id,
          auctionId: id,
          queueOrder: 1,
          status: 'QUEUED',
          teamId: null,
          soldPrice: null,
          biddingStartedAt: null,
          biddingEndsAt: null,
          completedAt: null,
        },
        data: {
          status: 'LIVE',
          biddingStartedAt: transition.now,
          biddingEndsAt: transition.biddingEndsAt,
        },
      });

      if (updated.count !== 1) {
        conflict('First Custom Fresh player activation failed.');
      }
    }

    assertAuthority();

    const completed = await tx.auction.updateMany({
      where: {
        id,
        status: 'ACTIVE',
        phase: 'IDLE',
      },
      data: {
        phase: transition.phase,
        currentSetNumber: transition.currentSetNumber,
        preparationEndsAt: transition.preparationEndsAt,
      },
    });

    if (completed.count !== 1) {
      conflict('Custom Fresh activation transition failed.');
    }

    assertAuthority();

    return Object.freeze({
      auctionId: id,
      datasetId: null,
      rulebookId: null,
      queueMode: auction.queueMode,
      status: 'ACTIVE' as const,
      phase: transition.phase,
      currentSetNumber: transition.currentSetNumber,
      preparationEndsAt:
        transition.preparationEndsAt?.toISOString() ?? null,
      livePlayerId: transition.setWise ? null : first.id,
      biddingEndsAt:
        transition.biddingEndsAt?.toISOString() ?? null,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

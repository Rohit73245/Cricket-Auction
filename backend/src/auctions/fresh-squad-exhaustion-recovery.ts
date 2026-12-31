import { ConflictException } from '@nestjs/common';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type FreshSquadExhaustionRecoveryResult =
  | Readonly<{
      kind: 'UNCHANGED';
      auctionId: string;
    }>
  | Readonly<{
      kind:
        | 'FINAL_REVIEW_REQUIRED'
        | 'REAUCTION_ELIGIBILITY_REQUIRED'
        | 'INCOMPLETE_SQUADS';
      auctionId: string;
      totalTeamCount: number;
      completedTeamCount: number;
      unsoldPlayerCount: number;
    }>;

/**
 * Reads durable exhaustion state under the auction parent lock.
 *
 * Does not activate players, authorize reauction, complete an
 * auction or mutate financial state.
 */
export async function recoverFreshSquadExhaustion(
  prisma: Pick<PrismaClient, '$transaction'>,
  auctionId: string,
): Promise<FreshSquadExhaustionRecoveryResult> {
  if (
    typeof auctionId !== 'string' ||
    auctionId.length !== 36 ||
    !UUID.test(auctionId)
  ) {
    throw new ConflictException('Invalid auction identifier.');
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM public."Auction"
      WHERE "id" = ${auctionId}::uuid
      FOR UPDATE
    `;

    const unchanged = () => Object.freeze({
      kind: 'UNCHANGED' as const,
      auctionId,
    });

    if (locked.length === 0) {
      return unchanged();
    }

    if (
      locked.length !== 1 ||
      locked[0]?.id !== auctionId
    ) {
      throw new ConflictException('Invalid auction lock result.');
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
    });

    if (
      !auction ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'ACTIVE' ||
      auction.phase !== 'BIDDING'
    ) {
      return unchanged();
    }

    if (
      auction.emergencyPausedAt !== null ||
      auction.emergencyPauseRemainingMs !== null ||
      auction.emergencyPausePhase !== null ||
      auction.emergencyPausePlayerId !== null ||
      auction.finalReviewStartedAt !== null ||
      auction.finalReviewEndsAt !== null
    ) {
      throw new ConflictException(
        'Invalid exhaustion recovery lifecycle state.',
      );
    }

    if (
      !(auction.queueFinalizedAt instanceof Date) ||
      !Number.isFinite(auction.queueFinalizedAt.getTime()) ||
      auction.queueFinalizedAt.getTime() > Date.now()
    ) {
      throw new ConflictException(
        'Exhaustion requires a finalized queue.',
      );
    }

    const players = await tx.auctionPlayer.findMany({
      where: { auctionId },
      select: {
        id: true,
        auctionId: true,
        status: true,
      },
    });

    if (players.length === 0) {
      throw new ConflictException('Missing auction inventory.');
    }

    const playerIds = new Set<string>();

    for (const player of players) {
      if (
        player.auctionId !== auctionId ||
        playerIds.has(player.id)
      ) {
        throw new ConflictException('Invalid auction inventory.');
      }

      playerIds.add(player.id);
    }

    if (players.some(
      (player) =>
        player.status === 'LIVE' ||
        player.status === 'QUEUED',
    )) {
      return unchanged();
    }

    if (players.some(
      (player) =>
        player.status !== 'SOLD' &&
        player.status !== 'UNSOLD',
    )) {
      throw new ConflictException(
        'Unexpected exhausted inventory status.',
      );
    }

    const teams = await tx.auctionTeam.findMany({
      where: { auctionId },
      select: {
        id: true,
        auctionId: true,
        squadCompletedAt: true,
        squadCompletionSource: true,
      },
    });

    if (teams.length < 2) {
      throw new ConflictException(
        'Invalid participating team inventory.',
      );
    }

    const teamIds = new Set<string>();
    let completedTeamCount = 0;

    for (const team of teams) {
      if (
        team.auctionId !== auctionId ||
        teamIds.has(team.id)
      ) {
        throw new ConflictException(
          'Invalid participating team.',
        );
      }

      teamIds.add(team.id);

      if (
        team.squadCompletedAt === null &&
        team.squadCompletionSource === null
      ) {
        continue;
      }

      if (
        !(team.squadCompletedAt instanceof Date) ||
        !Number.isFinite(team.squadCompletedAt.getTime()) ||
        team.squadCompletedAt.getTime() <
          auction.queueFinalizedAt.getTime() ||
        team.squadCompletedAt.getTime() > Date.now() ||
        (
          team.squadCompletionSource !== 'DECLARE' &&
          team.squadCompletionSource !== 'AUTO_MAXIMUM'
        )
      ) {
        throw new ConflictException(
          'Invalid squad completion metadata.',
        );
      }

      completedTeamCount++;
    }

    const unsoldPlayerCount = players.filter(
      (player) => player.status === 'UNSOLD',
    ).length;

    const kind =
      completedTeamCount === teams.length
        ? 'FINAL_REVIEW_REQUIRED' as const
        : unsoldPlayerCount > 0
          ? 'REAUCTION_ELIGIBILITY_REQUIRED' as const
          : 'INCOMPLETE_SQUADS' as const;

    return Object.freeze({
      kind,
      auctionId,
      totalTeamCount: teams.length,
      completedTeamCount,
      unsoldPlayerCount,
    });
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

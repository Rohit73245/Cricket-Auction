import {
  NotFoundException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

import {
  loadBoundFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unavailable(): NotFoundException {
  return new NotFoundException(
    'Fresh Squad setup unavailable.',
  );
}

export async function readAuthorizedFreshSquadSetup(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  requestedId: string,
) {
  if (
    typeof requestedId !== 'string' ||
    !UUID.test(requestedId)
  ) {
    throw unavailable();
  }

  const auctionId = requestedId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$queryRaw`
      SELECT set_config('lock_timeout', '3s', true)
    `;

    const actor = await lockAndValidateAuctionActor(
      tx,
      authenticated,
    );

    function requireFreshActor(): void {
      const now = Date.now();

      if (
        actor.userId !== authenticated.identity.userId ||
        actor.sessionId !== authenticated.identity.sessionId ||
        actor.emailVerified !== true ||
        !Number.isSafeInteger(actor.sessionExpiresAt) ||
        actor.sessionExpiresAt <= now ||
        !Number.isSafeInteger(authenticated.identity.expiresAt) ||
        authenticated.identity.expiresAt <= Math.floor(now / 1000)
      ) {
        throw unavailable();
      }
    }

    requireFreshActor();

    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM public."Auction"
      WHERE "id" = ${auctionId}::uuid
      FOR UPDATE
    `;

    if (
      rows.length !== 1 ||
      rows[0]?.id !== auctionId
    ) {
      throw unavailable();
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        name: true,
        hostUserId: true,
        mode: true,
        format: true,
        status: true,
        phase: true,
        visibility: true,
        leagueId: true,
        season: true,
        rulebookId: true,
        datasetId: true,
        selectedTeams: true,
        queueMode: true,
        excludedPlayerIds: true,
        configurationLockedAt: true,
        queueFinalizedAt: true,
      },
    });

    if (
      !auction ||
      auction.id !== auctionId ||
      auction.hostUserId !== actor.userId ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE' ||
      auction.visibility !== 'PRIVATE' ||
      !auction.rulebookId ||
      !auction.datasetId
    ) {
      throw unavailable();
    }

    requireFreshActor();

    const bound = await loadBoundFreshSquadSnapshots(
      tx,
      auctionId,
    );

    if (
      bound.rulebook.id !== auction.rulebookId ||
      bound.dataset.id !== auction.datasetId
    ) {
      throw unavailable();
    }

    const initializedTeams = await tx.auctionTeam.findMany({
      where: { auctionId },
      orderBy: { teamCode: 'asc' },
      select: {
        id: true,
        teamCode: true,
        teamName: true,
        totalPurse: true,
        remainingPurse: true,
        retentionDeduction: true,
      },
    });

    const initializedPlayerCount =
      await tx.auctionPlayer.count({
        where: { auctionId },
      });

    requireFreshActor();

    return {
      auction,
      rulebook: {
        id: bound.rulebook.id,
        version: bound.rulebook.version,
        contentDigest: bound.rulebook.contentDigest,
        currency: bound.rulebook.currency,
        teamPurse: bound.rulebook.teamPurse,
        minimumSquadSize: bound.rulebook.minimumSquadSize,
        maximumSquadSize: bound.rulebook.maximumSquadSize,
        maximumOverseasPlayers:
          bound.rulebook.maximumOverseasPlayers,
        minimumLocalPlayers:
          bound.rulebook.minimumLocalPlayers,
        minimumUnder22Players:
          bound.rulebook.minimumUnder22Players,
        bidIncrements: bound.rulebook.bidIncrements,
        eligibilityPolicy: bound.rulebook.eligibilityPolicy,
      },
      dataset: {
        id: bound.dataset.id,
        version: bound.dataset.version,
        contentDigest: bound.dataset.contentDigest,
      },
      officialTeams: bound.teams.map(team => ({
        teamCode: team.teamCode,
        teamName: team.teamName,
      })),
      officialPlayers: bound.players.map(player => ({
        playerId: player.playerId,
        playerName: player.playerName,
        nationality: player.nationality,
        role: player.role,
        classification: player.classification,
        isOverseas: player.isOverseas,
        isIndianUncapped: player.isIndianUncapped,
        historicalTeamCode: player.historicalTeamCode,
        officialRetainedTeamCode:
          player.officialRetainedTeamCode,
        isOfficialAuctionListed:
          player.isOfficialAuctionListed,
        isEligibleReleasedPlayer:
          player.isEligibleReleasedPlayer,
        basePrice: player.basePrice,
        priceSource: player.priceSource,
        officialSerial: player.officialSerial,
        officialSetNumber: player.officialSetNumber,
        officialSetCode: player.officialSetCode,
      })),
      initializedTeams: initializedTeams.map(team => ({
        id: team.id,
        teamCode: team.teamCode,
        teamName: team.teamName,
        totalPurse: team.totalPurse.toFixed(2),
        remainingPurse: team.remainingPurse.toFixed(2),
        retentionDeduction:
          team.retentionDeduction.toFixed(2),
      })),
      initializedPlayerCount,
    };
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

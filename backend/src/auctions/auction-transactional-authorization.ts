import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  allowsAuctionPermission,
  type AuctionPermission,
} from './auction-authorization.policy.js';

export interface AuctionAuthorizationRequest {
  readonly auctionId: string;
  readonly permission: AuctionPermission;
  readonly teamId?: string;
}

export interface AuthorizedAuctionActor
  extends LockedAuctionActor {
  readonly auctionId: string;
  readonly permission: AuctionPermission;
  readonly teamId: string | null;
}

function denied(): ForbiddenException {
  return new ForbiddenException(
    'Auction permission denied.',
  );
}

/**
 * Internal transaction helper.
 *
 * The caller must supply trusted authentication evidence
 * and retain the same transaction through all mutations.
 *
 * Lock order:
 * User -> AuthSession -> Auction -> AuctionTeam.
 *
 * All membership and ownership mutations must coordinate
 * using the same parent auction lock.
 */
export async function authorizeAuctionTransaction(
  tx: Prisma.TransactionClient,
  authenticated: AuthenticatedSession,
  request: AuctionAuthorizationRequest,
): Promise<AuthorizedAuctionActor> {
  if (
    !request ||
    !isValidUserId(request.auctionId) ||
    ![
      'WATCH',
      'CONFIGURE',
      'INITIALIZE',
      'START',
      'CONTROL',
      'BID',
    ].includes(request.permission)
  ) {
    throw denied();
  }

  const auctionId = request.auctionId.toLowerCase();
  const permission = request.permission;

  if (
    request.teamId !== undefined &&
    !isValidUserId(request.teamId)
  ) {
    throw denied();
  }

  const teamId = request.teamId?.toLowerCase() ?? null;

  if (permission === 'BID' && teamId === null) {
    throw denied();
  }

  const actor = await lockAndValidateAuctionActor(
    tx,
    authenticated,
  );

  return authorizeLockedActor(
    tx,
    authenticated,
    actor,
    auctionId,
    permission,
    teamId,
  );
}

/**
 * Private continuation of transactional authorization.
 * The caller has already locked User and AuthSession.
 * Never export this function as an independent authority.
 */
async function authorizeLockedActor(
  tx: Prisma.TransactionClient,
  authenticated: AuthenticatedSession,
  actor: LockedAuctionActor,
  auctionId: string,
  permission: AuctionPermission,
  teamId: string | null,
): Promise<AuthorizedAuctionActor> {
  const auctionRows = await tx.$queryRaw<
    Array<{ id: string }>
  >`
    SELECT "id"
    FROM public."Auction"
    WHERE "id" = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (
    auctionRows.length !== 1 ||
    auctionRows[0]?.id !== auctionId
  ) {
    throw new NotFoundException(
      'Auction unavailable.',
    );
  }

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      hostUserId: true,
      visibility: true,
    },
  });

  if (!auction || auction.id !== auctionId) {
    throw denied();
  }

  const membership =
    await tx.auctionMembership.findUnique({
      where: {
        auctionId_userId: {
          auctionId,
          userId: actor.userId,
        },
      },
      select: {
        auctionId: true,
        userId: true,
        role: true,
      },
    });

  if (
    membership &&
    (
      membership.auctionId !== auctionId ||
      membership.userId !== actor.userId
    )
  ) {
    throw denied();
  }

  let teamOwnerUserId: string | null = null;
  let teamAuctionId: string | null = null;

  if (teamId !== null) {
    const teamRows = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      SELECT "id"
      FROM public."AuctionTeam"
      WHERE "id" = ${teamId}::uuid
        AND "auctionId" = ${auctionId}::uuid
      FOR UPDATE
    `;

    if (
      teamRows.length !== 1 ||
      teamRows[0]?.id !== teamId
    ) {
      throw denied();
    }

    const team = await tx.auctionTeam.findUnique({
      where: { id: teamId },
      select: {
        id: true,
        auctionId: true,
        ownerUserId: true,
      },
    });

    if (
      !team ||
      team.id !== teamId ||
      team.auctionId !== auctionId
    ) {
      throw denied();
    }

    teamOwnerUserId = team.ownerUserId;
    teamAuctionId = team.auctionId;
  } else if (permission === 'WATCH') {
    const ownedTeam = await tx.auctionTeam.findFirst({
      where: {
        auctionId,
        ownerUserId: actor.userId,
      },
      select: {
        auctionId: true,
        ownerUserId: true,
      },
    });

    if (ownedTeam) {
      teamOwnerUserId = ownedTeam.ownerUserId;
      teamAuctionId = ownedTeam.auctionId;
    }
  }

  if (
    !Number.isSafeInteger(
      authenticated.identity.expiresAt,
    ) ||
    authenticated.identity.expiresAt <=
      Math.floor(Date.now() / 1000) ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= Date.now()
  ) {
    throw denied();
  }

  const allowed = allowsAuctionPermission({
    actorId: actor.userId,
    sessionActive: true,
    emailVerified: actor.emailVerified,
    auctionId,
    hostUserId: auction.hostUserId,
    visibility: auction.visibility,
    membershipRole: membership?.role ?? null,
    teamOwnerUserId,
    teamAuctionId,
  }, permission);

  if (!allowed) {
    throw denied();
  }

  return Object.freeze({
    ...actor,
    auctionId,
    permission,
    teamId,
  });
}

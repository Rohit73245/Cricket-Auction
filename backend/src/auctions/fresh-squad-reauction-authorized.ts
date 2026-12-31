import {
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

import * as rounds from './fresh-squad-reauction-round-prisma.js';

import {
  persistLockedFreshSquadReauctionBid,
} from './fresh-squad-reauction-bid-prisma.js';


type Database = Pick<PrismaClient, '$transaction'>;

type Authority = {
  auctionId: string;
  permission: 'CONTROL' | 'BID';
  teamId?: string;
};

function canonicalId(value: string): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  ) {
    throw new ConflictException('Invalid reauction identity.');
  }

  return value;
}

function assertAuthority(
  authenticated: AuthenticatedSession,
  actor: AuthorizedAuctionActor,
  expected: Authority,
): void {
  const now = Date.now();

  if (
    !actor ||
    actor.auctionId !== expected.auctionId ||
    actor.permission !== expected.permission ||
    actor.teamId !== (expected.teamId ?? null) ||
    actor.emailVerified !== true ||
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    throw new ForbiddenException(
      'Reauction authority is invalid or expired.',
    );
  }
}

async function executeAuthorized<T>(
  prisma: Database,
  authenticated: AuthenticatedSession,
  expected: Authority,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  canonicalId(expected.auctionId);

  if (expected.permission === 'BID') {
    canonicalId(expected.teamId!);
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`
      SET LOCAL lock_timeout = '3s'
    `;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      expected,
    );

    assertAuthority(authenticated, actor, expected);

    if (expected.permission === 'CONTROL') {
      const auction = await tx.auction.findUnique({
        where: { id: expected.auctionId },
        select: {
          id: true,
          hostUserId: true,
        },
      });

      if (
        !auction ||
        auction.id !== expected.auctionId ||
        auction.hostUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Reauction operation requires the current host.',
        );
      }
    } else {
      const team = await tx.auctionTeam.findUnique({
        where: { id: expected.teamId! },
        select: {
          id: true,
          auctionId: true,
          ownerUserId: true,
        },
      });

      if (
        !team ||
        team.id !== expected.teamId ||
        team.auctionId !== expected.auctionId ||
        team.ownerUserId !== actor.userId
      ) {
        throw new ForbiddenException(
          'Reauction operation requires the current team owner.',
        );
      }
    }

    assertAuthority(authenticated, actor, expected);

    const result = await operation(tx);

    // Throwing here rolls back the complete transaction
    // if authentication expired during the operation.
    assertAuthority(authenticated, actor, expected);

    return result;
  }, {
    isolationLevel: 'Serializable',
    maxWait: 5000,
    timeout: 15000,
  });
}

export function readAuthorizedReauctionHostSelection(
  prisma: Database,
  authenticated: AuthenticatedSession,
  auctionId: string,
  roundId: string,
) {
  canonicalId(roundId);

  return executeAuthorized(
    prisma,
    authenticated,
    { auctionId, permission: 'CONTROL' },
    tx => rounds.readLockedReauctionHostSelection(
      tx, auctionId, roundId,
    ),
  );
}

export function readAuthorizedReauctionTeamRequests(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof rounds.readLockedReauctionTeamRequests
  >[1],
) {
  canonicalId(input.roundId);

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    teamId: input.teamId,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      teamId: request.teamId,
      permission: 'BID',
    },
    tx => rounds.readLockedReauctionTeamRequests(
      tx, request,
    ),
  );
}

export function requestAuthorizedReauctionPlayer(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof rounds.requestLockedReauctionPlayer
  >[1],
) {
  canonicalId(input.roundId);
  canonicalId(input.auctionPlayerId);

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    teamId: input.teamId,
    auctionPlayerId: input.auctionPlayerId,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      teamId: request.teamId,
      permission: 'BID',
    },
    tx => rounds.requestLockedReauctionPlayer(
      tx, request,
    ),
  );
}

export function withdrawAuthorizedReauctionRequest(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof rounds.withdrawLockedReauctionRequest
  >[1],
) {
  canonicalId(input.roundId);
  canonicalId(input.requestId);

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    teamId: input.teamId,
    requestId: input.requestId,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      teamId: request.teamId,
      permission: 'BID',
    },
    tx => rounds.withdrawLockedReauctionRequest(
      tx, request,
    ),
  );
}

export function cancelAuthorizedReauctionDraft(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof rounds.cancelLockedReauctionDraft
  >[1],
) {
  canonicalId(input.roundId);

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      permission: 'CONTROL',
    },
    tx => rounds.cancelLockedReauctionDraft(
      tx, request,
    ),
  );
}

export function createAuthorizedReauctionRound(
  prisma: Database,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  return executeAuthorized(
    prisma,
    authenticated,
    { auctionId, permission: 'CONTROL' },
    tx => rounds.createLockedReauctionRound(tx, auctionId),
  );
}

export function finalizeAuthorizedReauctionRound(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof rounds.finalizeLockedReauctionRound
  >[1],
) {
  canonicalId(input.auctionId);
  canonicalId(input.roundId);

  // Snapshot caller input before the asynchronous transaction.
  const request = structuredClone(input);

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      permission: 'CONTROL',
    },
    tx => rounds.finalizeLockedReauctionRound(
      tx, request,
    ),
  );
}


export function startAuthorizedReauctionRound(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<typeof rounds.startLockedReauctionRound>[1],
) {
  canonicalId(input.auctionId);
  canonicalId(input.roundId);

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    { auctionId: request.auctionId, permission: 'CONTROL' },
    tx => rounds.startLockedReauctionRound(tx, request),
  );
}


/**
 * Internal authorized reauction bid operation.
 *
 * Reuses the shared serializable transaction,
 * session validation, auction parent lock and
 * current team-owner authorization.
 *
 * Not exposed through a public route.
 */
export function placeAuthorizedReauctionBid(
  prisma: Database,
  authenticated: AuthenticatedSession,
  input: Parameters<
    typeof persistLockedFreshSquadReauctionBid
  >[1],
) {
  canonicalId(input.auctionId);
  canonicalId(input.roundId);
  canonicalId(input.attemptId);
  canonicalId(input.teamId);

  if (
    typeof input.amount !== 'number' ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0
  ) {
    throw new ConflictException(
      'Invalid reauction bid amount.',
    );
  }

  const request = Object.freeze({
    auctionId: input.auctionId,
    roundId: input.roundId,
    attemptId: input.attemptId,
    teamId: input.teamId,
    amount: input.amount,
  });

  return executeAuthorized(
    prisma,
    authenticated,
    {
      auctionId: request.auctionId,
      teamId: request.teamId,
      permission: 'BID',
    },
    tx => persistLockedFreshSquadReauctionBid(
      tx, request,
    ),
  );
}

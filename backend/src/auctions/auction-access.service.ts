import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  AuthenticatedSessionService,
  readOptionalRefreshEvidence,
  type AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import type {
  AuctionPermission,
} from './auction-authorization.policy.js';

type AuthenticationRequest = Pick<
  Request,
  'headers' | 'rawHeaders'
>;

function unavailable(): NotFoundException {
  return new NotFoundException('Auction unavailable.');
}

@Injectable()
export class AuctionAccessService {
  constructor(
    private readonly sessions: AuthenticatedSessionService,
  ) {}

  async authenticateOptional(
    request: AuthenticationRequest,
  ): Promise<AuthenticatedSession | null> {
    const evidence = readOptionalRefreshEvidence(request);

    if (evidence === null) {
      return null;
    }

    return this.sessions.requireActiveSession(request);
  }

  async authenticateRequired(
    request: AuthenticationRequest,
  ): Promise<AuthenticatedSession> {
    return this.sessions.requireActiveSession(request);
  }

  async authenticateSocketToken(
    token: unknown,
  ): Promise<AuthenticatedSession | null> {
    if (token === undefined) {
      return null;
    }

    if (
      typeof token !== 'string' ||
      token.length === 0 ||
      token.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
    ) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    const authorization = `Bearer ${token}`;

    return this.sessions.requireActiveSession({
      headers: { authorization },
      rawHeaders: ['Authorization', authorization],
    });
  }

  normalizeAuctionId(value: unknown): string {
    if (
      typeof value !== 'string' ||
      !isValidUserId(value)
    ) {
      throw unavailable();
    }

    return value.toLowerCase();
  }

  async authorizeLegacyWatch(
    tx: Prisma.TransactionClient,
    authenticated: AuthenticatedSession | null,
    requestedId: string,
  ): Promise<number | null> {
    const auctionId =
      this.normalizeAuctionId(requestedId);

    let sessionExpiresAt: number | null = null;

    if (authenticated !== null) {
      try {
        const actor = await authorizeAuctionTransaction(
          tx,
          authenticated,
          {
            auctionId,
            permission: 'WATCH',
          },
        );
        sessionExpiresAt = actor.sessionExpiresAt;
      } catch (error) {
        if (
          error instanceof ForbiddenException ||
          error instanceof NotFoundException
        ) {
          throw unavailable();
        }

        throw error;
      }
    } else {
      const locked = await tx.$queryRaw<
        Array<{ id: string }>
      >`
        SELECT "id"
        FROM public."Auction"
        WHERE "id" = ${auctionId}::uuid
        FOR UPDATE
      `;

      if (
        locked.length !== 1 ||
        locked[0]?.id !== auctionId
      ) {
        throw unavailable();
      }
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        format: true,
        visibility: true,
      },
    });

    if (
      !auction ||
      auction.id !== auctionId ||
      auction.format !== null ||
      (
        auction.visibility !== 'PUBLIC' &&
        auction.visibility !== 'PRIVATE'
      ) ||
      (
        authenticated === null &&
        auction.visibility !== 'PUBLIC'
      )
    ) {
      throw unavailable();
    }
    return sessionExpiresAt;
  }

  /**
   * Read-only authorization for formatted `CUSTOM_RETENTION` WebSocket events.
   * Requires an authenticated active session, canonical lock ordering, and
   * host or accepted team ownership for `PRIVATE` auctions. Keeps
   * `authorizeLegacyWatch` completely isolated and unchanged.
   */
  async authorizeFormattedWatch(
    tx: Prisma.TransactionClient,
    authenticated: AuthenticatedSession | null,
    requestedId: string,
  ): Promise<number> {
    if (authenticated === null) {
      throw unavailable();
    }

    const auctionId = this.normalizeAuctionId(requestedId);

    let sessionExpiresAt: number;
    let actorUserId: string;

    try {
      const actor = await authorizeAuctionTransaction(tx, authenticated, {
        auctionId,
        permission: 'WATCH',
      });
      sessionExpiresAt = actor.sessionExpiresAt;
      actorUserId = actor.userId;
    } catch (error) {
      if (
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      ) {
        throw unavailable();
      }
      throw error;
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        format: true,
        visibility: true,
        hostUserId: true,
        auctionTeams: {
          select: { ownerUserId: true },
        },
      },
    });

    if (
      !auction ||
      auction.id !== auctionId ||
      auction.format !== 'CUSTOM_RETENTION' ||
      (auction.visibility !== 'PUBLIC' && auction.visibility !== 'PRIVATE')
    ) {
      throw unavailable();
    }

    const isHost = auction.hostUserId === actorUserId;
    const isOwner = auction.auctionTeams.some(t => t.ownerUserId === actorUserId);

    if (auction.visibility === 'PRIVATE' && !isHost && !isOwner) {
      throw unavailable();
    }

    return sessionExpiresAt;
  }

  async authorizeLegacyMutation(
    tx: Prisma.TransactionClient,
    authenticated: AuthenticatedSession,
    requestedId: string,
    permission: Exclude<AuctionPermission, 'WATCH'>,
    teamId?: string,
  ): Promise<AuthorizedAuctionActor> {
    const auctionId =
      this.normalizeAuctionId(requestedId);

    if (
      ![
        'CONFIGURE',
        'INITIALIZE',
        'START',
        'CONTROL',
        'BID',
      ].includes(permission)
    ) {
      throw new ForbiddenException(
        'Auction permission denied.',
      );
    }

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId,
        permission,
        teamId,
      },
    );

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        format: true,
        hostUserId: true,
      },
    });

    if (
      !auction ||
      auction.id !== auctionId ||
      auction.format !== null
    ) {
      throw unavailable();
    }

    if (auction.hostUserId === null) {
      throw new ForbiddenException(
        'Auction permission denied.',
      );
    }

    return actor;
  }
}

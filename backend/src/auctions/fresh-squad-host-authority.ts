import { ForbiddenException } from '@nestjs/common';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import type {
  FreshSquadInitializationAuthority,
  AuthorizedInitializationConfiguration,
} from './fresh-squad-initialization-prisma.js';

import {
  allowsAuctionPermission,
} from './auction-authorization.policy.js';

export type TrustedConfigurationLoader = (
  tx: Prisma.TransactionClient,
  auctionId: string,
) => Promise<AuthorizedInitializationConfiguration | null>;

function denied(): ForbiddenException {
  return new ForbiddenException(
    'Fresh Squad initialization denied.',
  );
}

/**
 * Single-use, request-scoped internal authority.
 *
 * Authentication must come from the existing authenticated
 * session service. Configuration must come from a trusted
 * server-side loader, not directly from a request body.
 *
 * The initialization adapter owns the parent auction lock.
 */
export class FreshSquadHostAuthority
  implements FreshSquadInitializationAuthority {

  private attempted = false;
  private consumed = false;
  private authorizedAuctionId: string | null = null;

  private lockedTransaction:
    Prisma.TransactionClient | null = null;

  private actor: LockedAuctionActor | null = null;

  constructor(
    private readonly authenticated: AuthenticatedSession,
    private readonly loadConfiguration: TrustedConfigurationLoader,
  ) {}

  private requireFreshActor(
    actor: LockedAuctionActor,
  ): void {
    const now = Date.now();
    const tokenExpiry =
      this.authenticated.identity.expiresAt;

    if (
      !Number.isSafeInteger(tokenExpiry) ||
      tokenExpiry <= Math.floor(now / 1000) ||
      !Number.isSafeInteger(actor.sessionExpiresAt) ||
      actor.sessionExpiresAt <= now ||
      actor.emailVerified !== true
    ) {
      throw denied();
    }
  }

  assertAuthorizationFresh(
    tx: Prisma.TransactionClient,
    auctionId: string,
  ): void {
    if (
      !this.actor ||
      this.lockedTransaction !== tx ||
      this.authorizedAuctionId !== auctionId
    ) {
      throw denied();
    }

    this.requireFreshActor(this.actor);
  }

  async lockActorBeforeAuction(
    tx: Prisma.TransactionClient,
    actorId: string,
  ): Promise<void> {
    if (this.attempted) {
      throw denied();
    }

    this.attempted = true;

    const actor = await lockAndValidateAuctionActor(
      tx,
      this.authenticated,
    );

    if (
      actor.userId !== actorId ||
      actor.userId !==
        this.authenticated.identity.userId ||
      actor.sessionId !==
        this.authenticated.identity.sessionId
    ) {
      throw denied();
    }

    this.requireFreshActor(actor);

    this.actor = actor;
    this.lockedTransaction = tx;
  }

  async authorizeAndLoadConfiguration(
    tx: Prisma.TransactionClient,
    auctionId: string,
    actorId: string,
  ): Promise<AuthorizedInitializationConfiguration | null> {
    if (this.consumed) {
      throw denied();
    }

    this.consumed = true;

    const actor = this.actor;

    if (
      !actor ||
      this.lockedTransaction !== tx ||
      actor.userId !== actorId
    ) {
      throw denied();
    }

    this.requireFreshActor(actor);

    // Reacquire the same parent lock in the same transaction.
    // This also protects against an incorrect internal caller.
    const rows = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      SELECT "id"
      FROM public."Auction"
      WHERE "id" = ${auctionId}::uuid
      FOR UPDATE
    `;

    if (
      rows.length !== 1 ||
      rows[0]?.id !== auctionId
    ) {
      throw denied();
    }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        hostUserId: true,
        visibility: true,
        format: true,
        mode: true,
        status: true,
        phase: true,
      },
    });

    if (
      !auction ||
      auction.id !== auctionId ||
      auction.format !== 'FRESH_SQUAD' ||
      auction.mode !== 'EXISTING_LEAGUE' ||
      auction.status !== 'DRAFT' ||
      auction.phase !== 'IDLE'
    ) {
      throw denied();
    }

    this.requireFreshActor(actor);

    if (!allowsAuctionPermission({
      actorId: actor.userId,
      sessionActive: true,
      emailVerified: actor.emailVerified,
      auctionId,
      hostUserId: auction.hostUserId,
      visibility: auction.visibility,
      membershipRole: null,
      teamOwnerUserId: null,
      teamAuctionId: null,
    }, 'INITIALIZE')) {
      throw denied();
    }

    const config = await this.loadConfiguration(
      tx,
      auctionId,
    );

    this.requireFreshActor(actor);

    if (
      !config ||
      !Array.isArray(config.selectedTeamCodes) ||
      !Array.isArray(config.excludedPlayerIds) ||
      (
        config.queueMode !== 'ALL_PLAYERS' &&
        config.queueMode !== 'SET_WISE'
      )
    ) {
      throw denied();
    }

    this.authorizedAuctionId = auctionId;

    return Object.freeze({
      selectedTeamCodes: Object.freeze([
        ...config.selectedTeamCodes,
      ]),
      excludedPlayerIds: Object.freeze([
        ...config.excludedPlayerIds,
      ]),
      queueMode: config.queueMode,
    });
  }
}

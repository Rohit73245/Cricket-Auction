import { AuctionAccessService } from './auction-access.service.js';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma.service.js';

type AuctionPhase =
  | 'IDLE'
  | 'SET_PREPARATION'
  | 'BIDDING'
  | 'UNSOLD_NOMINATION'
  | 'FINISHED';

@WebSocketGateway({
  cors: {
    origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/],
  },
})
export class AuctionsGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  private server!: Server;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AuctionAccessService,
  ) {}

  private readonly subscriptions =
    new Map<Socket, Map<string, object>>();

  private readonly readySubscriptions =
    new WeakSet<object>();

  private deliveryQueue: Promise<void> =
    Promise.resolve();

  private eventSequence = 0;

  private readonly recoveryWatermarks =
    new WeakMap<object, number>();

  handleConnection(_client: Socket): void {}

  handleDisconnect(client: Socket): void {
    this.subscriptions.delete(client);
  }

  @SubscribeMessage('auction:join')
  async joinAuction(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { auctionId?: unknown },
  ): Promise<void> {
    if (!this.access || !client.connected) return;

    try {
      const auctionId =
        this.access.normalizeAuctionId(payload?.auctionId);

      let entries = this.subscriptions.get(client);

      if (!entries) {
        entries = new Map<string, object>();
        this.subscriptions.set(client, entries);
      }

      const subscription = {};
      entries.set(auctionId, subscription);

      const delivery = this.deliveryQueue.then(async () => {
        if (
          !this.subscriptionIsCurrent(
            client, auctionId, subscription,
          )
        ) return;

        await this.emitAuctionState(auctionId, client.id);
      });

      this.deliveryQueue = delivery.catch(() => {
        // Never fall back to unrestricted delivery.
      });

      await this.deliveryQueue;
    } catch {
      if (client.connected) {
        client.emit('auction:error', {
          message: 'Auction unavailable.',
        });
      }
    }
  }

  @SubscribeMessage('auction:leave')
  leaveAuction(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { auctionId?: unknown },
  ): void {
    if (!this.access) return;

    try {
      this.removeSubscription(
        client,
        this.access.normalizeAuctionId(payload?.auctionId),
      );
    } catch {
      // Invalid identifiers cannot change subscriptions.
    }
  }

  private removeSubscription(
    client: Socket,
    auctionId: string,
    expected?: object,
  ): void {
    const entries = this.subscriptions.get(client);

    if (!entries) return;

    if (
      expected !== undefined &&
      entries.get(auctionId) !== expected
    ) return;

    entries.delete(auctionId);

    if (entries.size === 0) {
      this.subscriptions.delete(client);
    }
  }

  private subscriptionIsCurrent(
    client: Socket,
    auctionId: string,
    subscription: object,
  ): boolean {
    return client.connected &&
      this.subscriptions.get(client)?.get(auctionId)
        === subscription;
  }

  async emitAuctionState(
    auctionId: string,
    clientId?: string,
  ): Promise<void> {
    // Fail closed until the recipient has been identified.
    if (!this.access || !clientId) return;

    const client = this.server.sockets.sockets.get(clientId);
    if (!client || !client.connected) return;

    let subscription: object | undefined;

    try {
      auctionId = this.access.normalizeAuctionId(auctionId);

      subscription =
        this.subscriptions.get(client)?.get(auctionId);

      if (!subscription) return;

      const authenticated = await this.access.authenticateSocketToken(
        client.handshake.auth?.token,
      );

      const delivery = await this.prisma.$transaction(async tx => {
        // Attempt legacy watch first; if unavailable, allow authenticated
        // CUSTOM_RETENTION subscribers into a safe RTM-only channel.
        let sessionExpiresAt: number | null;
        let isFormattedRtm = false;
        try {
          sessionExpiresAt = await this.access!.authorizeLegacyWatch(
            tx, authenticated, auctionId,
          );
        } catch {
          sessionExpiresAt = await this.access!.authorizeFormattedWatch(
            tx, authenticated, auctionId,
          );
          isFormattedRtm = true;
        }

        if (
          !subscription ||
          !this.subscriptionIsCurrent(
            client, auctionId, subscription,
          )
        ) return;

        if (
          authenticated !== null && (
          !Number.isSafeInteger(
            authenticated.identity.expiresAt,
          ) ||
          authenticated.identity.expiresAt <=
            Math.floor(Date.now() / 1000) ||
          sessionExpiresAt === null ||
          !Number.isSafeInteger(sessionExpiresAt) ||
          sessionExpiresAt <= Date.now()
        )
        ) return;

        if (isFormattedRtm) {
          return {
            sessionExpiresAt,
            isFormattedRtm: true as const,
            payload: { auctionId, channel: 'CUSTOM_RETENTION_RTM' },
          };
        }

    const auction = await tx.auction.findUnique({
      where: { id: auctionId },
      include: {
        leagueRules: true,
        auctionTeams: { orderBy: { teamCode: 'asc' } },
        auctionPlayers: {
          orderBy: { queueOrder: 'asc' },
          include: {
            player: true,
            team: true,
            bids: {
              where: { status: 'VALID' },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
              include: { team: true },
            },
          },
        },
      },
    });

    if (!auction || auction.format !== null) {
      return;
    }

    const currentPlayer =
      auction.auctionPlayers.find((player) => player.status === 'LIVE') ?? null;

    if (
      !subscription ||
      !this.subscriptionIsCurrent(
        client, auctionId, subscription,
      )
    ) return;

    if (
      authenticated !== null && (
          !Number.isSafeInteger(
            authenticated.identity.expiresAt,
          ) ||
          authenticated.identity.expiresAt <=
            Math.floor(Date.now() / 1000) ||
          sessionExpiresAt === null ||
          !Number.isSafeInteger(sessionExpiresAt) ||
          sessionExpiresAt <= Date.now()
        )
    ) {
      this.removeSubscription(
        client, auctionId, subscription,
      );
      return;
    }

    return { sessionExpiresAt, payload: {
      auction: {
        id: auction.id,
        name: auction.name,
        status: auction.status,
        phase: auction.phase,
        currentSetNumber: auction.currentSetNumber,
        preparationEndsAt: auction.preparationEndsAt,
        mode: auction.mode,
        visibility: auction.visibility,
        leagueId: auction.leagueId,
        season: auction.season,
      },
      currentPlayer,
      biddingEndsAt: currentPlayer?.biddingEndsAt ?? null,
      players: auction.auctionPlayers,
      teams: auction.auctionTeams,
    }};
      });

      if (!subscription) return;

      if (
        !this.subscriptionIsCurrent(
          client, auctionId, subscription,
        )
      ) return;

      if (
        !delivery ||
        !this.deliveryDeadlineValid(
          authenticated,
          delivery.sessionExpiresAt,
        )
      ) {
        this.removeSubscription(
          client, auctionId, subscription,
        );
        return;
      }

      if ('isFormattedRtm' in delivery && delivery.isFormattedRtm) {
        client.emit('auction:rtm-ready', delivery.payload);
      } else {
        client.emit('auction:state', delivery.payload);
      }
      this.readySubscriptions.add(subscription);
    } catch {
      if (subscription) {
        if (
          !this.subscriptionIsCurrent(
            client, auctionId, subscription,
          )
        ) return;

        this.removeSubscription(
          client, auctionId, subscription,
        );
      }

      if (!client.connected) return;

      client.emit('auction:error', {
        message: 'Auction unavailable.',
      });
    }
  }

  emitAuctionStatus(
    auctionId: string,
    payload: {
      status: string;
      phase?: import('../../generated/prisma/client.js').AuctionPhase;
      auction?: object;
    },
  ): void {
    this.broadcast(auctionId, 'auction:status', payload);
  }

  emitBid(
    auctionId: string,
    payload: {
      amount: number;
      team: object;
      player: object;
      biddingEndsAt: Date;
    },
  ): void {
    this.broadcast(auctionId, 'auction:bid', payload);
  }

  emitPlayerLive(
    auctionId: string,
    payload: { player: object; biddingEndsAt: Date | null; phase?: AuctionPhase },
  ): void {
    this.broadcast(auctionId, 'auction:player-live', payload);
  }

  emitPlayerSold(
    auctionId: string,
    payload: {
      player: object;
      team: object;
      soldPrice: unknown;
      result: object;
      phase?: AuctionPhase;
    },
  ): void {
    this.broadcast(auctionId, 'auction:player-sold', payload);
  }

  emitPlayerUnsold(auctionId: string, payload: { player: object; phase?: AuctionPhase }): void {
    this.broadcast(auctionId, 'auction:player-unsold', payload);
  }

  emitTeamUpdated(
    auctionId: string,
    payload: {
      teamName: string;
      remainingPurse: unknown;
      team?: object;
    },
  ): void {
    this.broadcast(auctionId, 'auction:team-updated', payload);
  }

  /**
   * Publishes an already-committed RTM lifecycle event only to currently
   * authorized subscribers of the matching auction room.
   */
  emitRtmEvent(
    auctionId: string,
    payload: object,
  ): void {
    this.broadcast(auctionId, 'auction:rtm-updated', payload, true);
  }

  private broadcast(
    requestedId: string,
    event: string,
    payload: object,
    formattedOnly = false,
  ): void {
    if (!this.access) return;

    let auctionId: string;

    try {
      auctionId =
        this.access.normalizeAuctionId(requestedId);
    } catch {
      return;
    }

    const eventSequence = ++this.eventSequence;

    const recipients: Array<{
      client: Socket;
      subscription: object;
      needsSnapshot: boolean;
    }> = [];

    for (const [client, entries] of this.subscriptions) {
      const subscription = entries.get(auctionId);

      if (subscription && client.connected) {
        recipients.push({
          client,
          subscription,
          needsSnapshot: !this.readySubscriptions.has(subscription),
        });
      }
    }

    this.deliveryQueue = this.deliveryQueue
      .then(async () => {
        for (const recipient of recipients) {
          if (
            !this.subscriptionIsCurrent(
              recipient.client,
              auctionId,
              recipient.subscription,
            )
          ) continue;

          if (
            !this.readySubscriptions.has(recipient.subscription)
          ) continue;

          const recoveredThrough =
            this.recoveryWatermarks.get(
              recipient.subscription,
            ) ?? 0;

          if (eventSequence <= recoveredThrough) {
            continue;
          }

          if (recipient.needsSnapshot) {
            // Events already queued before this read are
            // represented by the committed recovery snapshot.
            const recoveryThrough = this.eventSequence;

            await this.emitAuctionState(
              auctionId,
              recipient.client.id,
            );

            if (
              this.subscriptionIsCurrent(
                recipient.client,
                auctionId,
                recipient.subscription,
              ) &&
              this.readySubscriptions.has(
                recipient.subscription,
              )
            ) {
              this.recoveryWatermarks.set(
                recipient.subscription,
                recoveryThrough,
              );
            }

            continue;
          }

          await this.deliverAuthorizedEvent(
            recipient.client,
            auctionId,
            recipient.subscription,
            event,
            payload,
            formattedOnly,
          );
        }
      })
      .catch(() => {
        // Never fall back to unrestricted delivery.
      });
  }

  private deliveryDeadlineValid(
    authenticated: Awaited<
      ReturnType<AuctionAccessService['authenticateSocketToken']>
    >,
    sessionExpiresAt: number | null,
  ): boolean {
    if (authenticated === null) {
      return sessionExpiresAt === null;
    }

    return (
      Number.isSafeInteger(authenticated.identity.expiresAt) &&
      authenticated.identity.expiresAt >
        Math.floor(Date.now() / 1000) &&
      sessionExpiresAt !== null &&
      Number.isSafeInteger(sessionExpiresAt) &&
      sessionExpiresAt > Date.now()
    );
  }

  private async deliverAuthorizedEvent(
    client: Socket,
    auctionId: string,
    subscription: object,
    event: string,
    payload: object,
    formattedOnly = false,
  ): Promise<void> {
    if (!this.access) return;

    if (
      !this.subscriptionIsCurrent(
        client, auctionId, subscription,
      )
    ) return;

    try {
      const authenticated =
        await this.access.authenticateSocketToken(
          client.handshake.auth?.token,
        );

      const delivery = await this.prisma.$transaction(async tx => {
        const sessionExpiresAt = formattedOnly
          ? await this.access!.authorizeFormattedWatch(
              tx, authenticated, auctionId,
            )
          : await this.access!.authorizeLegacyWatch(
              tx, authenticated, auctionId,
            );

        if (
          !this.subscriptionIsCurrent(
            client, auctionId, subscription,
          )
        ) return;

        if (
          authenticated !== null && (
          !Number.isSafeInteger(
            authenticated.identity.expiresAt,
          ) ||
          authenticated.identity.expiresAt <=
            Math.floor(Date.now() / 1000) ||
          sessionExpiresAt === null ||
          !Number.isSafeInteger(sessionExpiresAt) ||
          sessionExpiresAt <= Date.now()
        )
        ) {
          this.removeSubscription(
            client, auctionId, subscription,
          );
          return;
        }

        return { sessionExpiresAt };
      });

      if (
        !this.subscriptionIsCurrent(
          client, auctionId, subscription,
        )
      ) return;

      if (
        !delivery ||
        !this.deliveryDeadlineValid(
          authenticated,
          delivery.sessionExpiresAt,
        )
      ) {
        this.removeSubscription(
          client, auctionId, subscription,
        );
        return;
      }

      client.emit(event, payload);
    } catch {
      this.removeSubscription(
        client, auctionId, subscription,
      );
    }
  }

}

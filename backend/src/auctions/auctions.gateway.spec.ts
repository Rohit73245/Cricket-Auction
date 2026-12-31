import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server, Socket } from 'socket.io';
import type { PrismaService } from '../prisma.service.js';
import type { AuctionAccessService } from './auction-access.service.js';
import { AuctionsGateway } from './auctions.gateway.js';

describe('AuctionsGateway', () => {
  let gateway: AuctionsGateway;

  const auctionId = '11111111-1111-4111-8111-111111111111';
  const clientId = 'socket-1';

  const preparationEndsAt =
    new Date('2026-12-04T10:01:00.000Z');

  const biddingEndsAt =
    new Date('2026-12-04T10:01:30.000Z');

  const team = {
    id: 'team-mi',
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    remainingPurse: 1250000000,
  };

  const masterPlayer = {
    id: 'master-player-1',
    name: 'Test Player',
    role: 'BATTER',
    nationality: 'India',
  };

  const queuedPlayer = {
    id: 'auction-player-1',
    status: 'QUEUED',
    queueOrder: 1,
    setNumber: 4,
    setCode: 'BA1',
    basePrice: 20000000,
    biddingEndsAt: null,
    player: masterPlayer,
    team: null,
    bids: [],
  };

  const livePlayer = {
    ...queuedPlayer,
    status: 'LIVE',
    biddingEndsAt,
  };

  const preparationAuction = {
    format: null,
    id: auctionId,
    name: 'Gateway Test Auction',
    status: 'ACTIVE',
    phase: 'SET_PREPARATION',
    currentSetNumber: 4,
    preparationEndsAt,
    mode: 'EXISTING_LEAGUE',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    leagueRules: {},
    auctionTeams: [team],
    auctionPlayers: [queuedPlayer],
  };

  const tx = {
    auction: {
      findUnique: vi.fn(),
    },
  };

  const prisma = {
    auction: tx.auction,
    $transaction: vi.fn(),
  };

  const access = {
    normalizeAuctionId: vi.fn(),
    authenticateSocketToken: vi.fn(),
    authorizeLegacyWatch: vi.fn(),
  };

  const emit = vi.fn();

  const server = {
    to: vi.fn(() => ({ emit })),
    sockets: {
      sockets: new Map<string, Socket>(),
    },
  };

  const client = {
    id: clientId,
    connected: true,
    handshake: {
      auth: {} as Record<string, unknown>,
    },
    join: vi.fn(),
    leave: vi.fn(),
    emit: vi.fn(),
  };

  const socket = client as unknown as Socket;

  beforeEach(() => {
    vi.resetAllMocks();

    client.connected = true;
    client.handshake.auth = {};

    server.sockets.sockets.clear();
    server.sockets.sockets.set(clientId, socket);

    prisma.$transaction.mockImplementation(
      async (callback: (value: typeof tx) => unknown) =>
        callback(tx),
    );

    access.normalizeAuctionId.mockImplementation(
      (value: unknown) => {
        if (
          typeof value !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
        ) {
          throw new Error('Auction unavailable.');
        }
        return value.toLowerCase();
      },
    );

    access.authenticateSocketToken.mockResolvedValue(null);
    access.authorizeLegacyWatch.mockResolvedValue(null);

    server.to.mockReturnValue({ emit });

    client.join.mockResolvedValue(undefined);
    client.leave.mockResolvedValue(undefined);

    prisma.auction.findUnique.mockResolvedValue(
      preparationAuction,
    );

    gateway = new AuctionsGateway(
      prisma as unknown as PrismaService,
      access as unknown as AuctionAccessService,
    );

    Object.assign(gateway, {
      server: server as unknown as Server,
    });
  });

  async function flushDelivery(): Promise<void> {
    const delivery = gateway as unknown as {
      deliveryQueue: Promise<void>;
    };

    for (let attempt = 0; attempt < 100; attempt++) {
      const pending = delivery.deliveryQueue;

      await pending;

      if (pending === delivery.deliveryQueue) {
        return;
      }
    }

    throw new Error(
      'Delivery queue did not stabilize',
    );
  }

  async function subscribe(): Promise<void> {
    await gateway.joinAuction(socket, { auctionId });

    expect(client.emit).toHaveBeenCalledWith(
      'auction:state',
      expect.any(Object),
    );

    client.emit.mockClear();
    access.authorizeLegacyWatch.mockClear();
    access.authenticateSocketToken.mockClear();
  }

  describe('Authorized subscription membership', () => {
    it.each([
      undefined,
      null,
      '',
      123,
      {},
    ])('rejects an invalid auction ID: %s', async (value) => {
      await gateway.joinAuction(socket, {
        auctionId: value,
      });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );

      expect(prisma.auction.findUnique)
        .not.toHaveBeenCalled();

      expect(client.join).not.toHaveBeenCalled();
      expect(server.to).not.toHaveBeenCalled();
    });

    it('rejects a nonexistent auction', async () => {
      access.authorizeLegacyWatch.mockRejectedValueOnce(
        new Error('Auction unavailable.'),
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );

      expect(client.join).not.toHaveBeenCalled();
      expect(server.to).not.toHaveBeenCalled();
    });

    it('authorizes the subscription and sends a private snapshot', async () => {
      await gateway.joinAuction(socket, { auctionId });

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledWith(tx, null, auctionId);

      expect(client.join).not.toHaveBeenCalled();
      expect(server.to).not.toHaveBeenCalled();

      expect(client.emit).toHaveBeenCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            id: auctionId,
            phase: 'SET_PREPARATION',
            currentSetNumber: 4,
            preparationEndsAt,
          }),
        }),
      );
    });

    it('removes the correct auction subscription', async () => {
      await subscribe();

      gateway.leaveAuction(socket, { auctionId });

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
      expect(client.leave).not.toHaveBeenCalled();
    });

    it('ignores a non-string leave request', async () => {
      await subscribe();

      gateway.leaveAuction(socket, {
        auctionId: 123,
      });

      const payload = { status: 'ACTIVE' };

      gateway.emitAuctionStatus(auctionId, payload);
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledWith(
        'auction:status', payload,
      );

      expect(client.leave).not.toHaveBeenCalled();
    });
  });

  describe('Auction snapshots', () => {
    it('broadcasts complete preparation metadata', async () => {
      await gateway.joinAuction(socket, { auctionId });

      expect(server.to).not.toHaveBeenCalled();

      expect(client.emit).toHaveBeenCalledWith(
        'auction:state',
        {
          auction: {
            id: auctionId,
            name: preparationAuction.name,
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            currentSetNumber: 4,
            preparationEndsAt,
            mode: 'EXISTING_LEAGUE',
            visibility: 'PRIVATE',
            leagueId: 'IPL',
            season: '2026',
          },
          currentPlayer: null,
          biddingEndsAt: null,
          players: [queuedPlayer],
          teams: [team],
        },
      );
    });

    it('loads ordered teams and players with only the latest valid bid', async () => {
      await gateway.joinAuction(socket, { auctionId });

      expect(prisma.auction.findUnique)
        .toHaveBeenCalledWith({
          where: { id: auctionId },
          include: {
            leagueRules: true,
            auctionTeams: {
              orderBy: { teamCode: 'asc' },
            },
            auctionPlayers: {
              orderBy: { queueOrder: 'asc' },
              include: {
                player: true,
                team: true,
                bids: {
                  where: { status: 'VALID' },
                  orderBy: [
                    { createdAt: 'desc' },
                    { id: 'desc' },
                  ],
                  take: 1,
                  include: { team: true },
                },
              },
            },
          },
        });
    });

    it('includes the live player and persisted bidding deadline', async () => {
      const currentPlayer = {
        ...livePlayer,
        bids: [{
          id: 'bid-1',
          amount: 22000000,
          team,
        }],
      };

      prisma.auction.findUnique.mockResolvedValueOnce({
        ...preparationAuction,
        phase: 'BIDDING',
        preparationEndsAt: null,
        auctionPlayers: [currentPlayer],
      });

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            phase: 'BIDDING',
            currentSetNumber: 4,
            preparationEndsAt: null,
          }),
          currentPlayer,
          biddingEndsAt,
          players: [currentPlayer],
          teams: [team],
        }),
      );
    });

    it('preserves explicit null preparation metadata', async () => {
      prisma.auction.findUnique.mockResolvedValueOnce({
        ...preparationAuction,
        status: 'DRAFT',
        phase: 'IDLE',
        currentSetNumber: null,
        preparationEndsAt: null,
      });

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            status: 'DRAFT',
            phase: 'IDLE',
            currentSetNumber: null,
            preparationEndsAt: null,
          }),
          currentPlayer: null,
          biddingEndsAt: null,
        }),
      );
    });

    it('includes terminal auction status without a live player', async () => {
      const settledPlayer = {
        ...queuedPlayer,
        status: 'SOLD',
        team,
        soldPrice: 22000000,
      };

      prisma.auction.findUnique.mockResolvedValueOnce({
        ...preparationAuction,
        status: 'COMPLETED',
        phase: 'FINISHED',
        preparationEndsAt: null,
        auctionPlayers: [settledPlayer],
      });

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            status: 'COMPLETED',
            phase: 'FINISHED',
          }),
          currentPlayer: null,
          biddingEndsAt: null,
          players: [settledPlayer],
        }),
      );
    });

    it('does not emit a snapshot for a missing auction', async () => {
      prisma.auction.findUnique.mockResolvedValueOnce(null);

      await gateway.joinAuction(socket, { auctionId });

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).not.toHaveBeenCalled();
    });
  });

  describe('Auction lifecycle broadcasts', async () => {
    beforeEach(async () => {
      await subscribe();
    });

    it('broadcasts the preparation status and deadline', async () => {
      const payload = {
        status: 'ACTIVE',
        phase: 'SET_PREPARATION' as const,
        auction: {
          id: auctionId,
          currentSetNumber: 4,
          preparationEndsAt,
        },
      };

      gateway.emitAuctionStatus(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();

      expect(client.emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('broadcasts the bidding transition with explicit null preparation deadline', async () => {
      const payload = {
        status: 'ACTIVE',
        phase: 'BIDDING' as const,
        auction: {
          id: auctionId,
          currentSetNumber: 4,
          preparationEndsAt: null,
        },
      };

      gateway.emitAuctionStatus(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('broadcasts the live player and server deadline', async () => {
      const payload = {
        phase: 'BIDDING' as const,
        player: livePlayer,
        biddingEndsAt,
      };

      gateway.emitPlayerLive(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:player-live',
        payload,
      );
    });

    it('broadcasts the accepted bid and leading team', async () => {
      const payload = {
        amount: 22000000,
        team,
        player: masterPlayer,
        biddingEndsAt,
      };

      gateway.emitBid(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:bid',
        payload,
      );
    });

    it('broadcasts the sold player and settlement result', async () => {
      const payload = {
        player: masterPlayer,
        team,
        soldPrice: 22000000,
        phase: 'IDLE' as const,
        result: {
          ...livePlayer,
          status: 'SOLD',
          team,
          soldPrice: 22000000,
        },
      };

      gateway.emitPlayerSold(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:player-sold',
        payload,
      );
    });

    it('broadcasts the unsold player result', async () => {
      const payload = {
        player: {
          ...livePlayer,
          status: 'UNSOLD',
          soldPrice: null,
          team: null,
        },
        phase: 'IDLE' as const,
      };

      gateway.emitPlayerUnsold(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:player-unsold',
        payload,
      );
    });

    it('broadcasts the updated team purse', async () => {
      const payload = {
        teamName: team.teamName,
        remainingPurse: 1228000000,
        team: {
          ...team,
          remainingPurse: 1228000000,
        },
      };

      gateway.emitTeamUpdated(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:team-updated',
        payload,
      );
    });

    it('broadcasts auction completion', async () => {
      const payload = {
        status: 'COMPLETED',
        phase: 'FINISHED' as const,
      };

      gateway.emitAuctionStatus(auctionId, payload);
      await flushDelivery();

      expect(server.to).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('targets independent subscriptions without mixing broadcasts', async () => {
      const secondAuctionId =
        '22222222-2222-4222-8222-222222222222';

      const secondClient = {
        id: 'socket-2',
        connected: true,
        handshake: { auth: {} },
        emit: vi.fn(),
      };

      const secondSocket =
        secondClient as unknown as Socket;

      server.sockets.sockets.set(
        secondClient.id, secondSocket,
      );

      prisma.auction.findUnique.mockResolvedValueOnce({
        ...preparationAuction,
        id: secondAuctionId,
      });

      await gateway.joinAuction(secondSocket, {
        auctionId: secondAuctionId,
      });

      expect(secondClient.emit).toHaveBeenCalledWith(
        'auction:state', expect.any(Object),
      );

      secondClient.emit.mockClear();

      const firstPayload = {
        status: 'ACTIVE',
        phase: 'SET_PREPARATION' as const,
      };

      const secondPayload = {
        status: 'COMPLETED',
        phase: 'FINISHED' as const,
      };

      gateway.emitAuctionStatus(auctionId, firstPayload);
      gateway.emitAuctionStatus(
        secondAuctionId, secondPayload,
      );

      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:status', firstPayload,
      );

      expect(secondClient.emit)
        .toHaveBeenCalledExactlyOnceWith(
          'auction:status', secondPayload,
        );

      expect(server.to).not.toHaveBeenCalled();
    });
  });

  describe('WebSocket security regressions', () => {
    it('rejects invalid supplied credentials without anonymous fallback', async () => {
      client.handshake.auth.token = 'invalid-token';

      access.authenticateSocketToken.mockRejectedValueOnce(
        new Error('Invalid credentials'),
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(access.authenticateSocketToken)
        .toHaveBeenCalledWith('invalid-token');

      expect(access.authorizeLegacyWatch)
        .not.toHaveBeenCalled();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );
    });

    it('denies unauthorized private auction subscriptions', async () => {
      access.authorizeLegacyWatch.mockRejectedValueOnce(
        new Error('Auction unavailable.'),
      );

      await gateway.joinAuction(socket, { auctionId });

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(prisma.auction.findUnique)
        .not.toHaveBeenCalled();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );
    });

    it('reauthorizes each event and removes revoked subscriptions', async () => {
      await subscribe();

      access.authorizeLegacyWatch.mockRejectedValueOnce(
        new Error('Session revoked'),
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);

      expect(client.emit).not.toHaveBeenCalled();

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
      });

      await flushDelivery();

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('rejects an expired access token before snapshot delivery', async () => {
      access.authenticateSocketToken.mockResolvedValue({
        identity: {
          expiresAt: Math.floor(Date.now() / 1000) - 1,
        },
      });

      access.authorizeLegacyWatch.mockResolvedValue(
        Date.now() + 60000,
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(prisma.auction.findUnique)
        .not.toHaveBeenCalled();

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('rejects an expired database session before snapshot delivery', async () => {
      access.authenticateSocketToken.mockResolvedValue({
        identity: {
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        },
      });

      access.authorizeLegacyWatch.mockResolvedValue(
        Date.now() - 1,
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(prisma.auction.findUnique)
        .not.toHaveBeenCalled();

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('blocks events when the database session expires after joining', async () => {
      access.authenticateSocketToken.mockResolvedValue({
        identity: {
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        },
      });

      access.authorizeLegacyWatch.mockResolvedValue(
        Date.now() + 60000,
      );

      await subscribe();

      access.authorizeLegacyWatch.mockResolvedValue(
        Date.now() - 1,
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('invalidates queued delivery after leaving', async () => {
      await subscribe();

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      gateway.leaveAuction(socket, { auctionId });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('invalidates queued delivery after disconnecting', async () => {
      await subscribe();

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      client.connected = false;
      gateway.handleDisconnect(socket);

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
    });
  });

  describe('Post-transaction delivery safeguards', () => {
    it('does not emit a snapshot before transaction completion', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);
          expect(client.emit).not.toHaveBeenCalled();
          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:state', expect.any(Object),
      );
    });

    it('does not emit a snapshot when transaction completion fails', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          await callback(tx);
          throw new Error('Synthetic commit failure');
        },
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );

      client.emit.mockClear();

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();
      expect(client.emit).not.toHaveBeenCalled();
    });

    it('does not emit an event before transaction completion', async () => {
      await subscribe();

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);
          expect(client.emit).not.toHaveBeenCalled();
          return result;
        },
      );

      const payload = { status: 'ACTIVE' };

      gateway.emitAuctionStatus(auctionId, payload);
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:status', payload,
      );
    });

    it('does not emit an event when transaction completion fails', async () => {
      await subscribe();

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          await callback(tx);
          throw new Error('Synthetic commit failure');
        },
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('blocks snapshot delivery after leaving during transaction completion', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);
          gateway.leaveAuction(socket, { auctionId });
          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).not.toHaveBeenCalled();
    });

    it('blocks event delivery after session expiry during transaction completion', async () => {
      const initialTime = Date.now();

      access.authenticateSocketToken.mockResolvedValue({
        identity: {
          expiresAt: Math.floor(initialTime / 1000) + 120,
        },
      });

      access.authorizeLegacyWatch.mockResolvedValue(
        initialTime + 60000,
      );

      await subscribe();

      const clock = vi.spyOn(Date, 'now')
        .mockReturnValue(initialTime);

      try {
        prisma.$transaction.mockImplementationOnce(
          async (callback: (value: typeof tx) => unknown) => {
            const result = await callback(tx);
            clock.mockReturnValue(initialTime + 61000);
            return result;
          },
        );

        gateway.emitAuctionStatus(auctionId, {
          status: 'ACTIVE',
        });

        await flushDelivery();

        expect(client.emit).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    });
  });



  describe('Final authorization delivery boundary', () => {
    it('blocks an event when the viewer leaves during transaction completion', async () => {
      await subscribe();

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.leaveAuction(socket, { auctionId });

          return result;
        },
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
        phase: 'FINISHED',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('blocks an event when the viewer disconnects during transaction completion', async () => {
      await subscribe();

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          client.connected = false;
          gateway.handleDisconnect(socket);

          return result;
        },
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
        phase: 'FINISHED',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('does not deliver an old event to a replacement subscription', async () => {
      await subscribe();

      let replacement: Promise<unknown> | undefined;

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.leaveAuction(socket, { auctionId });

          replacement = gateway.joinAuction(
            socket,
            { auctionId },
          );

          return result;
        },
      );

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
        phase: 'FINISHED',
      });

      await flushDelivery();

      expect(replacement).toBeDefined();

      await replacement;
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:state',
        expect.any(Object),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(2);

      client.emit.mockClear();

      gateway.emitAuctionStatus(auctionId, {
        status: 'ACTIVE',
      });

      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:status',
        expect.objectContaining({
          status: 'ACTIVE',
        }),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(3);
    });
  });

  describe('Snapshot synchronization safeguards', () => {

    it('coalesces multiple pending events into one recovery snapshot', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          gateway.emitAuctionStatus(auctionId, {
            status: 'COMPLETED',
            phase: 'FINISHED',
          });

          prisma.auction.findUnique.mockResolvedValue({
            ...preparationAuction,
            status: 'COMPLETED',
            phase: 'FINISHED',
          });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      expect(client.emit).toHaveBeenLastCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            status: 'COMPLETED',
            phase: 'FINISHED',
          }),
        }),
      );

      expect(client.emit).not.toHaveBeenCalledWith(
        'auction:status',
        expect.anything(),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(2);
    });

    it('preserves an event published during recovery', async () => {
      prisma.$transaction
        .mockImplementationOnce(
          async (callback: (value: typeof tx) => unknown) => {
            const result = await callback(tx);

            gateway.emitAuctionStatus(auctionId, {
              status: 'ACTIVE',
            });

            return result;
          },
        )
        .mockImplementationOnce(
          async (callback: (value: typeof tx) => unknown) => {
            const result = await callback(tx);

            gateway.emitAuctionStatus(auctionId, {
              status: 'COMPLETED',
              phase: 'FINISHED',
            });

            return result;
          },
        );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(3);

      expect(client.emit).toHaveBeenLastCalledWith(
        'auction:status',
        expect.objectContaining({
          status: 'COMPLETED',
          phase: 'FINISHED',
        }),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(3);
    });

    it('continues authorized incremental delivery after recovery', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      client.emit.mockClear();
      access.authorizeLegacyWatch.mockClear();

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
        phase: 'FINISHED',
      });

      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:status',
        expect.objectContaining({
          status: 'COMPLETED',
          phase: 'FINISHED',
        }),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('isolates recovery state across replacement subscriptions', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      gateway.leaveAuction(socket, { auctionId });

      client.emit.mockClear();
      access.authorizeLegacyWatch.mockClear();

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
        phase: 'FINISHED',
      });

      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      expect(client.emit).toHaveBeenNthCalledWith(
        1,
        'auction:state',
        expect.any(Object),
      );

      expect(client.emit).toHaveBeenLastCalledWith(
        'auction:status',
        expect.objectContaining({
          status: 'COMPLETED',
          phase: 'FINISHED',
        }),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(2);
    });


    it('refreshes the snapshot when an update arrives during initialization', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          prisma.auction.findUnique.mockResolvedValue({
            ...preparationAuction,
            status: 'COMPLETED',
            phase: 'FINISHED',
          });

          gateway.emitAuctionStatus(auctionId, {
            status: 'COMPLETED',
            phase: 'FINISHED',
          });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      expect(client.emit).toHaveBeenLastCalledWith(
        'auction:state',
        expect.objectContaining({
          auction: expect.objectContaining({
            status: 'COMPLETED',
            phase: 'FINISHED',
          }),
        }),
      );

      expect(client.emit).not.toHaveBeenCalledWith(
        'auction:status',
        expect.anything(),
      );
    });

    it('does not recover pending events after leaving', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          gateway.leaveAuction(socket, { auctionId });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('does not recover events for a failed initial transaction', async () => {
      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          throw new Error('Synthetic transaction failure');
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('invalidates a queued snapshot when a newer join replaces it', async () => {
      const first = gateway.joinAuction(socket, { auctionId });
      const second = gateway.joinAuction(socket, { auctionId });

      await Promise.all([first, second]);
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledExactlyOnceWith(
        'auction:state',
        expect.any(Object),
      );

      expect(access.authorizeLegacyWatch)
        .toHaveBeenCalledTimes(1);
    });

    it('reauthorizes snapshot recovery and blocks revoked viewers', async () => {
      access.authorizeLegacyWatch
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('Session revoked'));

      prisma.$transaction.mockImplementationOnce(
        async (callback: (value: typeof tx) => unknown) => {
          const result = await callback(tx);

          gateway.emitAuctionStatus(auctionId, {
            status: 'ACTIVE',
          });

          return result;
        },
      );

      await gateway.joinAuction(socket, { auctionId });
      await flushDelivery();

      expect(client.emit).toHaveBeenCalledTimes(2);

      expect(client.emit).toHaveBeenLastCalledWith(
        'auction:error',
        { message: 'Auction unavailable.' },
      );

      client.emit.mockClear();

      gateway.emitAuctionStatus(auctionId, {
        status: 'COMPLETED',
      });

      await flushDelivery();

      expect(client.emit).not.toHaveBeenCalled();
    });
  });

});

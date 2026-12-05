import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server, Socket } from 'socket.io';
import type { PrismaService } from '../prisma.service.js';
import { AuctionsGateway } from './auctions.gateway.js';

describe('AuctionsGateway', () => {
  let gateway: AuctionsGateway;

  const auctionId = 'auction-1';
  const room = 'auction:auction-1';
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

  const prisma = {
    auction: {
      findUnique: vi.fn(),
    },
  };

  const emit = vi.fn();

  const server = {
    to: vi.fn(() => ({ emit })),
  };

  const client = {
    id: clientId,
    join: vi.fn(),
    leave: vi.fn(),
    emit: vi.fn(),
  };

  const socket = client as unknown as Socket;

  beforeEach(() => {
    vi.resetAllMocks();

    server.to.mockReturnValue({ emit });

    client.join.mockResolvedValue(undefined);
    client.leave.mockResolvedValue(undefined);

    prisma.auction.findUnique.mockResolvedValue(
      preparationAuction,
    );

    gateway = new AuctionsGateway(
      prisma as unknown as PrismaService,
    );

    Object.assign(gateway, {
      server: server as unknown as Server,
    });
  });

  describe('Room membership', () => {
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
        { message: 'A valid auction ID is required.' },
      );

      expect(prisma.auction.findUnique)
        .not.toHaveBeenCalled();

      expect(client.join).not.toHaveBeenCalled();
      expect(server.to).not.toHaveBeenCalled();
    });

    it('rejects a nonexistent auction', async () => {
      prisma.auction.findUnique.mockResolvedValueOnce(null);

      await gateway.joinAuction(socket, { auctionId });

      expect(client.emit).toHaveBeenCalledWith(
        'auction:error',
        { message: 'Auction not found.' },
      );

      expect(client.join).not.toHaveBeenCalled();
      expect(server.to).not.toHaveBeenCalled();
    });

    it('joins the correct room and sends a private snapshot', async () => {
      prisma.auction.findUnique
        .mockResolvedValueOnce({ id: auctionId });

      await gateway.joinAuction(socket, { auctionId });

      expect(prisma.auction.findUnique)
        .toHaveBeenNthCalledWith(1, {
          where: { id: auctionId },
          select: { id: true },
        });

      expect(client.join).toHaveBeenCalledWith(room);

      expect(server.to).toHaveBeenCalledWith(clientId);
      expect(server.to).not.toHaveBeenCalledWith(room);

      expect(emit).toHaveBeenCalledWith(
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

    it('leaves the correct auction room', async () => {
      await gateway.leaveAuction(socket, { auctionId });

      expect(client.leave).toHaveBeenCalledWith(room);
    });

    it('ignores a non-string leave request', async () => {
      await gateway.leaveAuction(socket, {
        auctionId: 123,
      });

      expect(client.leave).not.toHaveBeenCalled();
    });
  });

  describe('Auction snapshots', () => {
    it('broadcasts complete preparation metadata', async () => {
      await gateway.emitAuctionState(auctionId);

      expect(server.to).toHaveBeenCalledWith(room);

      expect(emit).toHaveBeenCalledWith(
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
      await gateway.emitAuctionState(auctionId);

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

      await gateway.emitAuctionState(auctionId);

      expect(emit).toHaveBeenCalledWith(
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

      await gateway.emitAuctionState(auctionId);

      expect(emit).toHaveBeenCalledWith(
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

      await gateway.emitAuctionState(auctionId);

      expect(emit).toHaveBeenCalledWith(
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

      await gateway.emitAuctionState(auctionId);

      expect(server.to).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('Auction lifecycle broadcasts', () => {
    it('broadcasts the preparation status and deadline', () => {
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

      expect(server.to).toHaveBeenCalledWith(room);

      expect(emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('broadcasts the bidding transition with explicit null preparation deadline', () => {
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

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('broadcasts the live player and server deadline', () => {
      const payload = {
        phase: 'BIDDING' as const,
        player: livePlayer,
        biddingEndsAt,
      };

      gateway.emitPlayerLive(auctionId, payload);

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:player-live',
        payload,
      );
    });

    it('broadcasts the accepted bid and leading team', () => {
      const payload = {
        amount: 22000000,
        team,
        player: masterPlayer,
        biddingEndsAt,
      };

      gateway.emitBid(auctionId, payload);

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:bid',
        payload,
      );
    });

    it('broadcasts the sold player and settlement result', () => {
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

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:player-sold',
        payload,
      );
    });

    it('broadcasts the unsold player result', () => {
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

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:player-unsold',
        payload,
      );
    });

    it('broadcasts the updated team purse', () => {
      const payload = {
        teamName: team.teamName,
        remainingPurse: 1228000000,
        team: {
          ...team,
          remainingPurse: 1228000000,
        },
      };

      gateway.emitTeamUpdated(auctionId, payload);

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:team-updated',
        payload,
      );
    });

    it('broadcasts auction completion', () => {
      const payload = {
        status: 'COMPLETED',
        phase: 'FINISHED' as const,
      };

      gateway.emitAuctionStatus(auctionId, payload);

      expect(server.to).toHaveBeenCalledWith(room);
      expect(emit).toHaveBeenCalledWith(
        'auction:status',
        payload,
      );
    });

    it('targets independent auction rooms without mixing broadcasts', () => {
      const secondAuctionId = 'auction-2';

      const firstPayload = {
        status: 'ACTIVE',
        phase: 'SET_PREPARATION' as const,
      };

      const secondPayload = {
        status: 'COMPLETED',
        phase: 'FINISHED' as const,
      };

      const firstRoomEmit = vi.fn();
      const secondRoomEmit = vi.fn();

      server.to
        .mockReturnValueOnce({ emit: firstRoomEmit })
        .mockReturnValueOnce({ emit: secondRoomEmit });

      gateway.emitAuctionStatus(auctionId, firstPayload);

      gateway.emitAuctionStatus(
        secondAuctionId,
        secondPayload,
      );

      expect(server.to).toHaveBeenNthCalledWith(
        1,
        'auction:auction-1',
      );

      expect(server.to).toHaveBeenNthCalledWith(
        2,
        'auction:auction-2',
      );

      expect(firstRoomEmit).toHaveBeenCalledExactlyOnceWith(
        'auction:status',
        firstPayload,
      );

      expect(secondRoomEmit).toHaveBeenCalledExactlyOnceWith(
        'auction:status',
        secondPayload,
      );
    });
  });
});

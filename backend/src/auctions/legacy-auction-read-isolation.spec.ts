import type { AuctionAccessService } from './auction-access.service.js';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service.js';
import type { Server, Socket } from 'socket.io';
import { AuctionsService } from './auctions.service.js';
import { AuctionsGateway } from './auctions.gateway.js';

const auctionId = '11111111-1111-4111-8111-111111111111';

const formats = [
  'FRESH_SQUAD',
  'OFFICIAL_RETENTION',
  'CUSTOM_RETENTION',
  undefined,
] as const;

const readMethods = [
  'findOne',
  'getEligiblePlayers',
  'getAuctionPlayers',
  'getAuctionTeams',
] as const;

function setup(format: unknown) {
  const auction = {
    id: auctionId,
    format,
    mode: 'EXISTING_LEAGUE',
    leagueId: 'IPL',
    season: '2026',
    visibility: 'PUBLIC',
    status: 'DRAFT',
    phase: 'IDLE',
    auctionPlayers: [],
    auctionTeams: [],
  };

  const prisma = {
    $transaction: vi.fn(
      async (callback: (tx: unknown) => unknown) =>
        callback(prisma),
    ),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      findMany: vi.fn().mockResolvedValue([]),
    },
    leagueAuctionPlayer: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  };

  const emit = vi.fn();

  const server = {
    to: vi.fn().mockReturnValue({ emit }),
    sockets: {
      sockets: new Map<string, Socket>(),
    },
  };

  const client = {
    id: 'test-socket',
    connected: true,
    handshake: {
      auth: {},
    },
    join: vi.fn().mockResolvedValue(undefined),
    leave: vi.fn().mockResolvedValue(undefined),
    emit: vi.fn(),
  };

  const access = {
    normalizeAuctionId: vi.fn((value: unknown) => {
      if (
        typeof value !== 'string' ||
        value.toLowerCase() !== auctionId
      ) {
        throw new Error('Auction unavailable.');
      }
      return value.toLowerCase();
    }),

    authenticateSocketToken: vi.fn(async () => null),

    authorizeLegacyWatch: vi.fn(
      async (_tx: unknown, _actor: unknown, id: string) => {
        const record = await prisma.auction.findUnique({
          where: { id },
        });

        if (
          !record ||
          record.id !== id ||
          record.format !== null
        ) {
          throw new Error('Auction unavailable.');
        }

        return null;
      },
    ),
  };

  server.sockets.sockets.set(
    client.id,
    client as unknown as Socket,
  );

  const gateway = new AuctionsGateway(
    prisma as unknown as PrismaService,
    access as unknown as AuctionAccessService,
  );

  Object.assign(gateway, {
    server: server as unknown as Server,
  });

  const service = new AuctionsService(
    prisma as unknown as PrismaService,
    gateway,
  );

  return {
    auction,
    prisma,
    service,
    gateway,
    access,
    server,
    client,
    socket: client as unknown as Socket,
    emit,
  };
}

describe('Legacy auction read isolation', () => {
  it('filters auction listings at the database query', async () => {
    const { service, prisma } = setup(null);

    await service.findAll();

    expect(prisma.auction.findMany).toHaveBeenCalledWith({
      where: { format: null },
      orderBy: { createdAt: 'desc' },
    });
  });

  describe.each(formats)(
    'Protected format: %s',
    (format) => {
      it.each(readMethods)(
        'rejects legacy %s',
        async (method) => {
          const { service, prisma } = setup(format);

          await expect(service[method](auctionId))
            .rejects.toBeInstanceOf(NotFoundException);

          expect(prisma.leagueAuctionPlayer.findMany)
            .not.toHaveBeenCalled();

          expect(prisma.auctionPlayer.findMany)
            .not.toHaveBeenCalled();

          expect(prisma.auctionTeam.findMany)
            .not.toHaveBeenCalled();
        },
      );

      it('rejects protected WebSocket subscriptions', async () => {
        const {
          gateway, socket, client, server, prisma, access,
        } = setup(format);

        await gateway.joinAuction(socket, { auctionId });

        expect(client.join).not.toHaveBeenCalled();
        expect(server.to).not.toHaveBeenCalled();

        expect(access.authorizeLegacyWatch)
          .toHaveBeenCalledWith(prisma, null, auctionId);

        expect(prisma.auction.findUnique)
          .toHaveBeenCalledTimes(1);

        expect(client.emit).toHaveBeenCalledExactlyOnceWith(
          'auction:error',
          { message: 'Auction unavailable.' },
        );

        await gateway.emitAuctionState(
          auctionId,
          client.id,
        );

        expect(client.emit).toHaveBeenCalledTimes(1);
      });

      it('rejects room state snapshots', async () => {
        const {
          gateway, server, emit, client, prisma,
        } = setup(format);

        await gateway.emitAuctionState(auctionId);

        expect(server.to).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
        expect(client.emit).not.toHaveBeenCalled();
        expect(prisma.auction.findUnique)
          .not.toHaveBeenCalled();
      });

      it('rejects direct client snapshots', async () => {
        const {
          gateway, server, emit, client, prisma,
        } = setup(format);

        await gateway.emitAuctionState(
          auctionId,
          client.id,
        );

        expect(server.to).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
        expect(client.emit).not.toHaveBeenCalled();
        expect(prisma.auction.findUnique)
          .not.toHaveBeenCalled();
      });
    },
  );

  it.each(readMethods)(
    'preserves legacy %s for explicit null format',
    async (method) => {
      const { service } = setup(null);

      await expect(service[method](auctionId))
        .resolves.toBeDefined();
    },
  );

  it.each(readMethods)(
    'rejects missing auctions through %s',
    async (method) => {
      const { service, prisma } = setup(null);

      prisma.auction.findUnique.mockResolvedValue(null);

      await expect(service[method](auctionId))
        .rejects.toBeInstanceOf(NotFoundException);
    },
  );

  it('preserves authorized legacy subscriptions', async () => {
    const {
      gateway, socket, client, server, access, prisma,
    } = setup(null);

    await gateway.joinAuction(socket, { auctionId });

    expect(access.authorizeLegacyWatch)
      .toHaveBeenCalledWith(prisma, null, auctionId);

    expect(client.join).not.toHaveBeenCalled();
    expect(server.to).not.toHaveBeenCalled();

    expect(client.emit).toHaveBeenCalledExactlyOnceWith(
      'auction:state',
      expect.objectContaining({
        auction: expect.objectContaining({
          id: auctionId,
        }),
      }),
    );

    client.emit.mockClear();

    gateway.leaveAuction(socket, { auctionId });

    await gateway.emitAuctionState(
      auctionId,
      client.id,
    );

    expect(client.emit).not.toHaveBeenCalled();
  });

  it('independently checks format when loading state', async () => {
    const {
      gateway, socket, prisma, emit, client, access,
    } = setup(null);

    prisma.auction.findUnique
      .mockResolvedValueOnce({
        id: auctionId,
        format: null,
      })
      .mockResolvedValueOnce({
        id: auctionId,
        format: 'FRESH_SQUAD',
      });

    await gateway.joinAuction(socket, { auctionId });

    expect(access.authorizeLegacyWatch)
      .toHaveBeenCalledTimes(1);

    expect(prisma.auction.findUnique)
      .toHaveBeenCalledTimes(2);

    expect(client.emit).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();

    // Restore a valid legacy record.
    prisma.auction.findUnique.mockResolvedValue({
      id: auctionId,
      format: null,
      visibility: 'PUBLIC',
      status: 'DRAFT',
      phase: 'IDLE',
      auctionPlayers: [],
      auctionTeams: [],
    });

    // A rejected subscription must not receive data.
    await gateway.emitAuctionState(
      auctionId,
      client.id,
    );

    gateway.emitAuctionStatus(auctionId, {
      status: 'ACTIVE',
    });

    await (
      gateway as unknown as {
        deliveryQueue: Promise<void>;
      }
    ).deliveryQueue;

    expect(client.emit).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();

    expect(access.authorizeLegacyWatch)
      .toHaveBeenCalledTimes(1);

    expect(prisma.auction.findUnique)
      .toHaveBeenCalledTimes(2);
  });
});

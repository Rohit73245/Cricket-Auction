import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { inspect } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  PrismaClient,
} from '../../generated/prisma/client.js';

import {
  createLockedReauctionRound,
} from './fresh-squad-reauction-round-prisma.js';

const enabled =
  process.env.CP20_M20_RUNTIME_ENABLED === '1';

describe.skipIf(!enabled)(
  'Fresh Squad real PostgreSQL reauction write fences',
  () => {

    let prisma: PrismaClient;

    const database = process.env.CP20_DATABASE ?? '';
    const socket = process.env.CP20_SOCKET ?? '';
    const directory = process.env.CP20_PGDATA ?? '';
    const zone = process.env.CP20_ZONE ?? '';
    const systemId = process.env.CP20_SYSTEM_ID ?? '';
    const port = Number(process.env.CP20_PORT);
    const role = 'cp20_guard_owner';

    const expectedTriggers = [
      'ReauctionRound_staged_write_fence',
      'ReauctionAttempt_staged_write_fence',
      'ReauctionRequest_staged_write_fence',
      'ReauctionRound_lifecycle_guard',
      'ReauctionAttempt_lifecycle_guard',
      'ReauctionRequest_lifecycle_guard',
      'Bid_01_reauction_lifecycle_guard',
      'Auction_reauction_lifecycle_guard',
      'ReauctionRound_verify_lifecycle',
      'ReauctionAttempt_verify_lifecycle',
      'ReauctionRound_protect_truncation',
      'ReauctionAttempt_protect_truncation',
      'ReauctionRequest_protect_truncation',
      'Bid_reauction_protect_truncation',
    ];

    async function expectFence(
      operation: () => Promise<unknown>,
    ) {
      let caught: unknown;

      try {
        await operation();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeDefined();

      expect(
        inspect(caught, { depth: 12 }),
      ).toContain('Reauction persistence is not enabled');
    }

    async function assertEmptyReauction() {
      expect(await prisma.reauctionRound.count()).toBe(0);
      expect(await prisma.reauctionAttempt.count()).toBe(0);
      expect(await prisma.reauctionRequest.count()).toBe(0);

      expect(
        await prisma.bid.count({
          where: {
            reauctionAttemptId: { not: null },
          },
        }),
      ).toBe(0);
    }

    beforeAll(async () => {

      if (
        ![
          'cp20_guard_full_utc',
          'cp20_guard_full_ist',
        ].includes(database) ||

        !['UTC', 'Asia/Kolkata'].includes(zone) ||

        database !== (
          zone === 'UTC'
            ? 'cp20_guard_full_utc'
            : 'cp20_guard_full_ist'
        ) ||

        systemId !== '7725348059862979824' ||

        !directory.endsWith(
          '/cp20-reauction-protection.mevHIPEb/pgdata',
        ) ||

        !socket.startsWith('/private/tmp/cp20-m20.') ||

        port !== 60945 ||

        process.env.DATABASE_URL !== undefined ||

        process.env.DIRECT_URL !== undefined ||

        realpathSync(socket) !== socket ||

        realpathSync(directory) !== directory
      ) {
        throw new Error('Unsafe CP20 M20 configuration');
      }

      const info = lstatSync(socket);

      if (
        !info.isDirectory() ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o777) !== 0o700
      ) {
        throw new Error('Private socket verification failed');
      }

      prisma = new PrismaClient({
        adapter: new PrismaPg({
          host: socket,
          port,
          user: role,
          database,
          options: `-c timezone=${zone}`,
          connectionTimeoutMillis: 3000,
          max: 5,
        }),
      });

      const identity = await prisma.$queryRaw<
        Array<{
          database: string;
          role: string;
          directory: string;
          systemId: string;
          timezone: string;
          socket: boolean;
          listen: string;
          port: string;
        }>
      >`
        SELECT
          current_database() AS database,
          current_user AS role,
          current_setting('data_directory') AS directory,
          system_identifier::text AS "systemId",
          current_setting('TimeZone') AS timezone,
          inet_server_addr() IS NULL AS socket,
          current_setting('listen_addresses') AS listen,
          current_setting('port') AS port
        FROM pg_control_system()
      `;

      expect(identity).toEqual([{
        database,
        role,
        directory,
        systemId,
        timezone: zone,
        socket: true,
        listen: '',
        port: String(port),
      }]);

      expect(await prisma.auction.count()).toBe(0);

      await assertEmptyReauction();

    });

    afterAll(async () => {
      if (prisma) {
        await prisma.$disconnect();
      }
    });

    it('preserves all permanent and staged database triggers', async () => {

      const triggers = await prisma.$queryRaw<
        Array<{
          name: string;
          enabled: string;
        }>
      >`
        SELECT
          tgname::text AS name,
          tgenabled::text AS enabled
        FROM pg_trigger
        WHERE NOT tgisinternal
      `;

      for (const name of expectedTriggers) {
        expect(
          triggers.filter(row => row.name === name),
        ).toEqual([{ name, enabled: 'O' }]);
      }

      const constraint = await prisma.$queryRaw<
        Array<{ validated: boolean }>
      >`
        SELECT convalidated AS validated
        FROM pg_constraint
        WHERE conname = 'Bid_reauction_staged_write_fence'
      `;

      expect(constraint).toEqual([{ validated: true }]);

    });

    it('blocks actual Prisma round creation', async () => {

      await expectFence(() =>
        prisma.reauctionRound.create({
          data: {
            auctionId: randomUUID(),
            roundNumber: 1,
          },
        }),
      );

    });

    it('blocks actual Prisma attempt creation', async () => {

      await expectFence(() =>
        prisma.reauctionAttempt.create({
          data: {
            auctionId: randomUUID(),
            roundId: randomUUID(),
            auctionPlayerId: randomUUID(),
            queueOrder: 1,
            basePrice: '100.00',
          },
        }),
      );

    });

    it('blocks actual Prisma player-request creation', async () => {

      await expectFence(() =>
        prisma.reauctionRequest.create({
          data: {
            auctionId: randomUUID(),
            roundId: randomUUID(),
            auctionPlayerId: randomUUID(),
            teamId: randomUUID(),
          },
        }),
      );

    });

    it('blocks round bulk deletion', async () => {

      await expectFence(() =>
        prisma.reauctionRound.deleteMany({
          where: { id: randomUUID() },
        }),
      );

    });

    it('blocks attempt bulk deletion', async () => {

      await expectFence(() =>
        prisma.reauctionAttempt.deleteMany({
          where: { id: randomUUID() },
        }),
      );

    });

    it('blocks request bulk deletion', async () => {

      await expectFence(() =>
        prisma.reauctionRequest.deleteMany({
          where: { id: randomUUID() },
        }),
      );

    });

    it('blocks two concurrent unauthorized staged writes', async () => {

      const auctionId = randomUUID();

      await Promise.all([
        expectFence(() =>
          prisma.reauctionRound.create({
            data: { auctionId, roundNumber: 1 },
          }),
        ),

        expectFence(() =>
          prisma.reauctionRound.create({
            data: { auctionId, roundNumber: 1 },
          }),
        ),
      ]);

      await assertEmptyReauction();

    });

    it('rolls back earlier transaction writes after a fence rejection', async () => {

      const playerId = randomUUID();

      await expectFence(() =>
        prisma.$transaction(async tx => {

          await tx.$executeRaw`
            INSERT INTO public."Player"
            (
              "id", "name", "role", "nationality",
              "basePrice", "updatedAt"
            )
            VALUES (
              ${playerId}::uuid,
              'CP20 M20 rollback fixture',
              (enum_range(NULL::public."PlayerRole"))[1],
              'India',
              100.00,
              CURRENT_TIMESTAMP
            )
          `;

          expect(
            await tx.player.findUnique({
              where: { id: playerId },
            }),
          ).not.toBeNull();

          await tx.reauctionRound.create({
            data: {
              auctionId: randomUUID(),
              roundNumber: 1,
            },
          });

        }),
      );

      expect(
        await prisma.player.findUnique({
          where: { id: playerId },
        }),
      ).toBeNull();

    });

    it('rejects the actual lifecycle writer without a valid parent', async () => {

      await expect(
        prisma.$transaction(tx =>
          createLockedReauctionRound(
            tx,
            randomUUID(),
          ),
        ),
      ).rejects.toThrow(/auction does not exist/i);

      await assertEmptyReauction();

    });

    it('preserves an empty reauction database after all rejected operations', async () => {

      await assertEmptyReauction();

      expect(await prisma.auction.count()).toBe(0);

    });

  },
);

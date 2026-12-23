import { randomBytes, randomUUID } from 'node:crypto';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  PrismaClient,
} from '../../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

import {
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

const enabled =
  process.env.CHECKPOINT18_POSTGRES_TEST === '1';

const databaseName =
  'cricket_auth_checkpoint18_e6f28ad1c8811b3b';

describe.skipIf(!enabled)(
  'Coordinated Google cleanup PostgreSQL integration',
  () => {
    let prisma: PrismaClient;
    let verifiedDatabase = false;

    const contextIds: string[] = [];
    const operationIds: string[] = [];
    const challengeIds: string[] = [];
    const enrollmentIds: string[] = [];

    function hex(): string {
      return randomBytes(32).toString('hex');
    }

    beforeAll(async () => {
      const connectionString =
        process.env.CHECKPOINT18_DATABASE_URL;

      if (!connectionString) {
        throw new Error('Missing isolated database URL');
      }

      const url = new URL(connectionString);

      if (
        url.hostname !== 'localhost' ||
        url.port !== '5432' ||
        url.pathname !== `/${databaseName}`
      ) {
        throw new Error('Unsafe database target');
      }

      prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString }),
      });

      const rows = await prisma.$queryRaw<
        Array<{ name: string; oid: string }>
      >`
        SELECT current_database() AS name,
               oid::text AS oid
        FROM pg_database
        WHERE datname = current_database()
      `;

      expect(rows).toEqual([
        { name: databaseName, oid: '59882' },
      ]);

      expect(await prisma.authGoogleChallenge.count()).toBe(0);
      expect(await prisma.authGoogleEnrollment.count()).toBe(0);
      expect(await prisma.authBrowserContext.count()).toBe(0);
      expect(await prisma.authOperation.count()).toBe(0);

      verifiedDatabase = true;
    });

    afterAll(async () => {
      if (!prisma) return;

      try {
        if (verifiedDatabase) {
          await prisma.$transaction(async (tx) => {
            await tx.authGoogleChallenge.deleteMany({
              where: { id: { in: challengeIds } },
            });

            await tx.authGoogleEnrollment.deleteMany({
              where: { id: { in: enrollmentIds } },
            });

            await tx.authOperation.deleteMany({
              where: { id: { in: operationIds } },
            });

            await tx.authBrowserContext.deleteMany({
              where: { id: { in: contextIds } },
            });
          });
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    async function operation(
      kind: 'GOOGLE_CHALLENGE' | 'GOOGLE_ENROLLMENT',
      now: Date,
    ) {
      const contextId = randomUUID();
      const operationId = randomUUID();

      contextIds.push(contextId);
      operationIds.push(operationId);

      const createdAt = new Date(
        now.getTime() - 600_000,
      );

      const expiresAt = new Date(
        createdAt.getTime() + 86_400_000,
      );

      await prisma.authBrowserContext.create({
        data: {
          id: contextId,
          credentialHash: hex(),
          cookieSlot: hex(),
          status: 'ACTIVE',
          revision: 1n,
          createdAt,
          expiresAt,
        },
      });

      await prisma.authOperation.create({
        data: {
          id: operationId,
          contextId,
          kind,
          status: 'PREPARED',
          recoveryTokenHash: hex(),
          recoveryCookieSlot: hex(),
          expectedContextRevision: 1n,
          createdAt,
          expiresAt,
        },
      });

      return operationId;
    }

    function timing(
      now: Date,
      expired: boolean,
      consumed: boolean,
    ) {
      const createdAt = new Date(
        now.getTime() - (expired ? 600_000 : 10_000),
      );

      const expiresAt = new Date(
        createdAt.getTime() + 300_000,
      );

      return {
        createdAt,
        expiresAt,
        consumedAt: consumed
          ? new Date(createdAt.getTime() + 1000)
          : null,
      };
    }

    it('deletes only expired legacy Google challenges', async () => {
      const now = new Date();

      const boundOperation = await operation(
        'GOOGLE_CHALLENGE',
        now,
      );

      const cases = [
        { expired: true, consumed: false, bound: false },
        { expired: true, consumed: true, bound: false },
        { expired: false, consumed: false, bound: false },
        { expired: false, consumed: true, bound: false },
        { expired: true, consumed: false, bound: true },
        { expired: true, consumed: true, bound: true },
      ];

      const records: Array<{
        id: string;
        shouldRemain: boolean;
      }> = [];

      for (let i = 0; i < cases.length; i++) {
        const item = cases[i];
        const id = randomUUID();

        challengeIds.push(id);

        const operationId = item.bound
          ? i === 4
            ? boundOperation
            : await operation('GOOGLE_CHALLENGE', now)
          : null;

        await prisma.authGoogleChallenge.create({
          data: {
            id,
            nonceHash: hex(),
            browserBindingHash: hex(),
            ...timing(now, item.expired, item.consumed),
            operationId,
            cookieSlot: item.bound ? hex() : null,
          },
        });

        records.push({
          id,
          shouldRemain: item.bound || !item.expired,
        });
      }

      const service = new GoogleChallengeCleanupService(
        prisma as unknown as PrismaService,
      );

      expect(
        await service.cleanupExpiredChallenges(),
      ).toEqual({ deletedChallenges: 2 });

      for (const record of records) {
        const persisted =
          await prisma.authGoogleChallenge.findUnique({
            where: { id: record.id },
          });

        expect(Boolean(persisted))
          .toBe(record.shouldRemain);
      }

      expect(
        await service.cleanupExpiredChallenges(),
      ).toEqual({ deletedChallenges: 0 });
    });

    it('deletes only expired legacy Google enrollments', async () => {
      const now = new Date();

      const cases = [
        { expired: true, consumed: false, bound: false },
        { expired: true, consumed: true, bound: false },
        { expired: false, consumed: false, bound: false },
        { expired: false, consumed: true, bound: false },
        { expired: true, consumed: false, bound: true },
        { expired: true, consumed: true, bound: true },
      ];

      const records: Array<{
        id: string;
        shouldRemain: boolean;
      }> = [];

      for (const item of cases) {
        const id = randomUUID();

        enrollmentIds.push(id);

        const operationId = item.bound
          ? await operation('GOOGLE_ENROLLMENT', now)
          : null;

        await prisma.authGoogleEnrollment.create({
          data: {
            id,
            tokenHash: hex(),
            browserBindingHash: hex(),
            subject: hex(),
            email: `${id}@example.test`,
            emailOwnership: 'GOOGLE_AUTHORITATIVE',
            fullName: 'Cleanup Test',
            ...timing(now, item.expired, item.consumed),
            operationId,
            cookieSlot: item.bound ? hex() : null,
          },
        });

        records.push({
          id,
          shouldRemain: item.bound || !item.expired,
        });
      }

      const service = new GoogleEnrollmentCleanupService(
        prisma as unknown as PrismaService,
      );

      expect(
        await service.cleanupExpiredEnrollments(),
      ).toEqual({ deletedEnrollments: 2 });

      for (const record of records) {
        const persisted =
          await prisma.authGoogleEnrollment.findUnique({
            where: { id: record.id },
          });

        expect(Boolean(persisted))
          .toBe(record.shouldRemain);
      }

      expect(
        await service.cleanupExpiredEnrollments(),
      ).toEqual({ deletedEnrollments: 0 });
    });

    it('preserves operation and context recovery evidence', async () => {
      expect(operationIds).toHaveLength(4);
      expect(contextIds).toHaveLength(4);

      expect(
        await prisma.authOperation.count({
          where: {
            id: { in: operationIds },
            status: 'PREPARED',
          },
        }),
      ).toBe(4);

      expect(
        await prisma.authBrowserContext.count({
          where: {
            id: { in: contextIds },
            status: 'ACTIVE',
            revision: 1n,
          },
        }),
      ).toBe(4);
    });
  },
);

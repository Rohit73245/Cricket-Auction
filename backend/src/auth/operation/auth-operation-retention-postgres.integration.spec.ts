import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PrismaPg } from '@prisma/adapter-pg';

import { Prisma, PrismaClient } from '../../../generated/prisma/client.js';

import type { PrismaService } from '../../prisma.service.js';

import { AuthOperationRetentionService } from './auth-operation-retention.service.js';

const EXPECTED_DATABASE = 'cricket_auth_checkpoint18_e6f28ad1c8811b3b';
const EXPECTED_OID = 59882;
const DAY_MS = 24 * 60 * 60 * 1000;

const enabled = process.env.CHECKPOINT18_POSTGRES_TEST === '1';

type OperationKind =
  | 'EMAIL_LOGIN'
  | 'GOOGLE_CHALLENGE'
  | 'GOOGLE_LOGIN'
  | 'GOOGLE_ENROLLMENT'
  | 'SESSION_REFRESH'
  | 'SESSION_RESTORE';

type OperationStatus =
  | 'PREPARED'
  | 'PROCESSING'
  | 'ACCOUNT_COMMITTED'
  | 'COMMITTED'
  | 'ACKNOWLEDGED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RECOVERY_REQUIRED'
  | 'RECOVERED'
  | 'HANDED_OFF';

type OperationOverrides = Readonly<{
  id?: string;
  contextId: string;
  kind: OperationKind;
  status: OperationStatus;
  expectedContextRevision?: bigint;
  createdAt?: Date;
  expiresAt?: Date;
  credentialConfirmedAt?: Date | null;
  accountCommittedAt?: Date | null;
  committedAt?: Date | null;
  acknowledgedAt?: Date | null;
  resolvedAt?: Date | null;
  processingDeadlineAt?: Date | null;
  userId?: string | null;
  sessionId?: string | null;
  refreshOutcome?: 'REFRESH_ROTATED' | 'REFRESH_REPLAY_REVOKED' | null;
  successorOperationId?: string | null;
}>;

const AUTH_TABLE_COUNTS = Prisma.sql`
  SELECT
    (SELECT count(*)::int FROM "AuthBrowserContext") AS contexts,
    (SELECT count(*)::int FROM "AuthOperation") AS operations,
    (SELECT count(*)::int FROM "AuthSession") AS sessions,
    (SELECT count(*)::int FROM "AuthRefreshTokenHistory")
      AS refresh_history,
    (SELECT count(*)::int FROM "AuthGoogleChallenge")
      AS google_challenges,
    (SELECT count(*)::int FROM "AuthGoogleEnrollment")
      AS google_enrollments,
    (SELECT count(*)::int FROM "AuthPreparationRequest")
      AS preparation_requests,
    (SELECT count(*)::int FROM "AuthLoginThrottle")
      AS login_throttles,
    (SELECT count(*)::int FROM "AuthLoginAttempt")
      AS login_attempts,
    (SELECT count(*)::int FROM "User") AS users,
    (SELECT count(*)::int FROM "AuthToken") AS auth_tokens,
    (SELECT count(*)::int FROM "AuthIdentity") AS identities
`;

const EXPECTED_FIXTURE_COUNTS = {
  contexts: 0,
  operations: 0,
  sessions: 0,
  refresh_history: 0,
  google_challenges: 0,
  google_enrollments: 0,
  preparation_requests: 0,
  login_throttles: 0,
  login_attempts: 0,
  users: 0,
  auth_tokens: 0,
  identities: 0,
};

describe.skipIf(!enabled)(
  'Authentication operation retention PostgreSQL integration',
  () => {
    let prisma: PrismaClient | undefined;
    let retention: AuthOperationRetentionService;
    let verifiedDatabase = false;
    let databaseNowMs = 0;

    const contextIds: string[] = [];
    const operationIds: string[] = [];
    const predecessorOperationIds: string[] = [];
    const sessionIds: string[] = [];
    const userIds: string[] = [];
    const refreshHistoryIds: string[] = [];
    const challengeIds: string[] = [];
    const enrollmentIds: string[] = [];

    function hex(): string {
      return randomBytes(32).toString('hex');
    }

    function databaseClient(): PrismaClient {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      return prisma;
    }

    async function readOnlyPreflight() {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SET TRANSACTION READ ONLY
        `;

        const identity = await tx.$queryRaw<
          Array<{
            database: string;
            oid: number;
            timezone: string;
            readOnly: string;
          }>
        >`
          SELECT
            current_database() AS database,
            oid::integer AS oid,
            current_setting('TimeZone') AS timezone,
            current_setting(
              'transaction_read_only'
            ) AS "readOnly"
          FROM pg_database
          WHERE datname = current_database()
        `;

        const schema = await tx.$queryRaw<
          Array<{ requiredColumns: number; requiredForeignKeys: number }>
        >`
          SELECT
            (
              SELECT count(*)::integer
              FROM (
                VALUES
                  ('AuthOperation','id'),
                  ('AuthOperation','contextId'),
                  ('AuthOperation','kind'),
                  ('AuthOperation','status'),
                  ('AuthOperation','refreshOutcome'),
                  ('AuthOperation','expectedContextRevision'),
                  ('AuthOperation','createdAt'),
                  ('AuthOperation','expiresAt'),
                  ('AuthOperation','processingDeadlineAt'),
                  ('AuthOperation','credentialConfirmedAt'),
                  ('AuthOperation','accountCommittedAt'),
                  ('AuthOperation','committedAt'),
                  ('AuthOperation','acknowledgedAt'),
                  ('AuthOperation','resolvedAt'),
                  ('AuthOperation','userId'),
                  ('AuthOperation','sessionId'),
                  ('AuthOperation','successorOperationId'),
                  ('AuthBrowserContext','revision'),
                  ('AuthSession','creationOperationId'),
                  ('AuthRefreshTokenHistory','rotationOperationId'),
                  ('AuthGoogleChallenge','operationId'),
                  ('AuthGoogleChallenge','consumptionOperationId'),
                  ('AuthGoogleEnrollment','operationId'),
                  ('AuthPreparationRequest','operationId')
              ) AS required(table_name, column_name)
              INNER JOIN information_schema.columns AS actual
                ON actual.table_schema = 'public'
                AND actual.table_name = required.table_name
                AND actual.column_name = required.column_name
            ) AS "requiredColumns",
            (
              SELECT count(*)::integer
              FROM pg_constraint
              WHERE contype = 'f'
                AND conname IN (
                  'AuthOperation_contextId_fkey',
                  'AuthOperation_userId_fkey',
                  'AuthOperation_sessionId_fkey',
                  'AuthSession_creationOperationId_fkey',
                  'AuthRefreshTokenHistory_rotationOperationId_fkey',
                  'AuthGoogleChallenge_operationId_fkey',
                  'AuthGoogleChallenge_consumptionOperationId_fkey',
                  'AuthGoogleEnrollment_operationId_fkey',
                  'AuthPreparationRequest_operationId_fkey',
                  'AuthOperation_successorOperationId_fkey'
                )
            ) AS "requiredForeignKeys"
        `;

        const fixtures = await tx.$queryRaw<
          Array<typeof EXPECTED_FIXTURE_COUNTS>
        >`${AUTH_TABLE_COUNTS}`;

        const connections = await tx.$queryRaw<
          Array<{ otherConnections: number }>
        >`
          SELECT count(*)::integer AS "otherConnections"
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
        `;

        const role = await tx.$queryRaw<Array<{ superuser: boolean }>>`
          SELECT rol.rolsuper AS superuser
          FROM pg_roles AS rol
          WHERE rol.rolname = current_user
        `;

        return {
          identity: identity[0],
          schema: schema[0],
          fixtures: fixtures[0],
          connections: connections[0],
          role: role[0],
        };
      });
    }

    async function databaseNow(): Promise<number> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const rows = await prisma.$queryRaw<Array<{ nowMs: bigint }>>`
        SELECT floor(
          extract(epoch FROM clock_timestamp()) * 1000
        )::bigint AS "nowMs"
      `;
      const nowMs = rows[0]?.nowMs;
      const now = typeof nowMs === 'bigint' ? Number(nowMs) : Number.NaN;

      if (!Number.isSafeInteger(now)) {
        throw new Error('Retention test database clock unavailable.');
      }

      return now;
    }

    async function createContext(
      nowMs = databaseNowMs,
      revision = 1n,
    ): Promise<string> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const id = randomUUID();
      const createdAt = new Date(nowMs - 32 * DAY_MS);

      contextIds.push(id);
      await prisma.authBrowserContext.create({
        data: {
          id,
          credentialHash: hex(),
          cookieSlot: hex(),
          status: 'EXPIRED',
          revision,
          createdAt,
          updatedAt: createdAt,
          expiresAt: new Date(createdAt.getTime() + 30 * DAY_MS),
        },
      });

      return id;
    }

    async function createOperation(
      overrides: OperationOverrides,
    ): Promise<string> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const id = overrides.id ?? randomUUID();
      const createdAt =
        overrides.createdAt ?? new Date(databaseNowMs - 32 * DAY_MS);
      const expiresAt =
        overrides.expiresAt ?? new Date(createdAt.getTime() + DAY_MS);
      const confirmedAt = createdAt.getTime() + 60_000;
      const resolvedAt = createdAt.getTime() + 120_000;
      const needsCredentialConfirmation =
        overrides.status === 'FAILED' || overrides.status === 'HANDED_OFF';

      operationIds.push(id);
      await prisma.authOperation.create({
        data: {
          id,
          contextId: overrides.contextId,
          kind: overrides.kind,
          status: overrides.status,
          recoveryTokenHash: hex(),
          recoveryCookieSlot: hex(),
          expectedContextRevision: overrides.expectedContextRevision ?? 1n,
          createdAt,
          updatedAt: createdAt,
          expiresAt,
          processingDeadlineAt: overrides.processingDeadlineAt ?? null,
          credentialConfirmedAt:
            overrides.credentialConfirmedAt ??
            (needsCredentialConfirmation ? new Date(confirmedAt) : null),
          accountCommittedAt: overrides.accountCommittedAt ?? null,
          committedAt: overrides.committedAt ?? null,
          acknowledgedAt: overrides.acknowledgedAt ?? null,
          resolvedAt:
            overrides.resolvedAt ??
            (overrides.status === 'FAILED' ||
            overrides.status === 'CANCELLED' ||
            overrides.status === 'RECOVERED' ||
            overrides.status === 'HANDED_OFF'
              ? new Date(resolvedAt)
              : null),
          userId: overrides.userId ?? null,
          sessionId: overrides.sessionId ?? null,
          refreshOutcome: overrides.refreshOutcome ?? null,
          successorOperationId: overrides.successorOperationId ?? null,
        },
      });

      return id;
    }

    async function createCandidate(
      kind: 'EMAIL_LOGIN' | 'GOOGLE_CHALLENGE' = 'EMAIL_LOGIN',
      status: 'FAILED' | 'CANCELLED' = 'FAILED',
    ): Promise<Readonly<{ id: string; contextId: string }>> {
      const contextId = await createContext();
      const id = await createOperation({
        contextId,
        kind,
        status,
      });

      return Object.freeze({ id, contextId });
    }

    async function createUser(): Promise<string> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const id = randomUUID();
      const username = 'ret' + id.replace(/-/g, '').slice(0, 12);

      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          fullName: 'Retention test fixture',
          username,
          usernameNormalized: username,
          email: `${username}@example.invalid`,
          passwordHash: null,
          emailVerifiedAt: null,
        },
      });

      return id;
    }

    async function createSession(
      userId: string,
      creationOperationId: string | null = null,
      nowMs = databaseNowMs,
    ): Promise<string> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const id = randomUUID();
      const now = new Date(nowMs);
      sessionIds.push(id);

      await prisma.authSession.create({
        data: {
          id,
          userId,
          refreshTokenHash: hex(),
          expiresAt: new Date(nowMs + 30 * DAY_MS),
          revokedAt: null,
          lastUsedAt: now,
          createdAt: now,
          updatedAt: now,
          browserContextId: null,
          refreshCookieSlot: hex(),
          refreshGeneration: 1n,
          isContextAuthoritative: false,
          creationOperationId,
        },
      });

      return id;
    }

    async function createGoogleChallenge(
      operationId: string,
      consumptionOperationId: string | null = null,
      nowMs = databaseNowMs,
    ): Promise<string> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const id = randomUUID();
      const createdAt = new Date(nowMs);
      challengeIds.push(id);

      await prisma.authGoogleChallenge.create({
        data: {
          id,
          nonceHash: hex(),
          browserBindingHash: hex(),
          createdAt,
          expiresAt: new Date(nowMs + 5 * 60_000),
          consumedAt: consumptionOperationId ? new Date(nowMs + 60_000) : null,
          operationId,
          cookieSlot: hex(),
          consumptionOperationId,
          consumptionGoogleSubject: consumptionOperationId
            ? 'retention-subject'
            : null,
          consumptionIdentityDigest: consumptionOperationId ? hex() : null,
        },
      });

      return id;
    }

    async function assertProtectedOperation(
      operationId: string,
    ): Promise<void> {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const result = await retention.deleteExpiredCompletedOperations(1);

      expect(result.discoveredCandidates).toBe(0);
      expect(result.deletedOperations).toBe(0);
      expect(
        await prisma.authOperation.findUnique({
          where: { id: operationId },
          select: { id: true },
        }),
      ).toEqual({ id: operationId });
    }

    async function cleanupFixtures(): Promise<void> {
      if (!verifiedDatabase || !prisma) {
        return;
      }

      await prisma.$transaction(async (tx) => {
        await tx.authGoogleChallenge.deleteMany({
          where: { id: { in: challengeIds } },
        });
        await tx.authGoogleEnrollment.deleteMany({
          where: { id: { in: enrollmentIds } },
        });
        await tx.authPreparationRequest.deleteMany({
          where: {
            operationId: { in: operationIds },
          },
        });
        await tx.authRefreshTokenHistory.deleteMany({
          where: { id: { in: refreshHistoryIds } },
        });
        await tx.authSession.updateMany({
          where: { id: { in: sessionIds } },
          data: { creationOperationId: null },
        });
        await tx.authOperation.updateMany({
          where: { id: { in: operationIds } },
          data: { sessionId: null },
        });
        await tx.authSession.deleteMany({
          where: { id: { in: sessionIds } },
        });
        await tx.authOperation.deleteMany({
          where: { id: { in: predecessorOperationIds } },
        });
        await tx.authOperation.deleteMany({
          where: {
            id: {
              in: operationIds,
              notIn: predecessorOperationIds,
            },
          },
        });
        await tx.authBrowserContext.deleteMany({
          where: { id: { in: contextIds } },
        });
        await tx.user.deleteMany({
          where: { id: { in: userIds } },
        });
      });

      contextIds.length = 0;
      operationIds.length = 0;
      predecessorOperationIds.length = 0;
      sessionIds.length = 0;
      userIds.length = 0;
      refreshHistoryIds.length = 0;
      challengeIds.length = 0;
      enrollmentIds.length = 0;
    }

    beforeAll(async () => {
      const connectionString = process.env.CHECKPOINT18_DATABASE_URL;
      const expectedTimezone = process.env.CHECKPOINT18_EXPECTED_TIMEZONE;

      if (
        !connectionString ||
        (expectedTimezone !== 'UTC' && expectedTimezone !== 'Asia/Kolkata')
      ) {
        throw new Error(
          'Isolated retention database configuration is required.',
        );
      }

      const url = new URL(connectionString);
      const expectedOptions = `-c timezone=${expectedTimezone}`;

      if (
        url.protocol !== 'postgresql:' ||
        url.hostname !== 'localhost' ||
        url.port !== '5432' ||
        url.pathname !== `/${EXPECTED_DATABASE}` ||
        url.username !== '' ||
        url.password !== '' ||
        url.hash !== '' ||
        url.searchParams.getAll('options').length !== 1 ||
        url.searchParams.get('options') !== expectedOptions ||
        [...url.searchParams.keys()].some((key) => key !== 'options')
      ) {
        throw new Error('Unsafe retention test database target.');
      }

      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString,
        }),
      });

      const preflight = await readOnlyPreflight();

      expect(preflight.identity).toEqual({
        database: EXPECTED_DATABASE,
        oid: EXPECTED_OID,
        timezone: expectedTimezone,
        readOnly: 'on',
      });
      expect(preflight.schema).toEqual({
        requiredColumns: 24,
        requiredForeignKeys: 10,
      });
      expect(preflight.fixtures).toEqual(EXPECTED_FIXTURE_COUNTS);
      expect(preflight.connections?.otherConnections).toBe(0);
      expect(typeof preflight.role?.superuser).toBe('boolean');

      databaseNowMs = await databaseNow();
      retention = new AuthOperationRetentionService(
        prisma as unknown as PrismaService,
      );
      verifiedDatabase = true;
    });

    afterEach(async () => {
      await cleanupFixtures();
    });

    afterAll(async () => {
      if (!prisma) {
        return;
      }

      try {
        await cleanupFixtures();

        if (verifiedDatabase) {
          const preflight = await readOnlyPreflight();
          expect(preflight.identity).toMatchObject({
            database: EXPECTED_DATABASE,
            oid: EXPECTED_OID,
          });
          expect(preflight.fixtures).toEqual(EXPECTED_FIXTURE_COUNTS);
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    it('preserves an operation during an uncommitted incoming session reference', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId);
      const client = databaseClient();

      const operationBefore = await client.authOperation.findUniqueOrThrow({
        where: { id: candidate.id },
      });

      const contextBefore = await client.authBrowserContext.findUniqueOrThrow({
        where: { id: candidate.contextId },
      });

      const sessionBefore = await client.authSession.findUniqueOrThrow({
        where: { id: sessionId },
      });

      await client.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

          await tx.authSession.update({
            where: { id: sessionId },
            data: { creationOperationId: candidate.id },
          });

          const references = await tx.authSession.findUniqueOrThrow({
            where: { id: sessionId },
          });

          expect(references.creationOperationId).toBe(candidate.id);

          const outside = await client.authSession.findUniqueOrThrow({
            where: { id: sessionId },
          });

          expect(outside).toEqual(sessionBefore);

          const result = await retention.deleteExpiredCompletedOperations(1);

          expect(result).toMatchObject({
            discoveredCandidates: 1,
            deletedOperations: 0,
            retainedChangedCandidates: 1,
            skippedBusyCandidates: 0,
          });

          expect(
            await tx.authOperation.findUniqueOrThrow({
              where: { id: candidate.id },
            }),
          ).toEqual(operationBefore);
        },
        {
          maxWait: 5000,
          timeout: 10000,
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        },
      );

      const committedReference = await client.authSession.findUniqueOrThrow({
        where: { id: sessionId },
      });

      expect(committedReference.creationOperationId).toBe(candidate.id);

      await assertProtectedOperation(candidate.id);

      expect(
        await client.authOperation.findUniqueOrThrow({
          where: { id: candidate.id },
        }),
      ).toEqual(operationBefore);

      expect(
        await client.authBrowserContext.findUniqueOrThrow({
          where: { id: candidate.contextId },
        }),
      ).toEqual(contextBefore);

      expect(
        await client.authSession.findUniqueOrThrow({
          where: { id: sessionId },
        }),
      ).toEqual(committedReference);
    }, 15000);

    it('rejects an incoming session reference after operation deletion', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId);
      const client = databaseClient();

      const sessionBefore = await client.authSession.findUniqueOrThrow({
        where: { id: sessionId },
      });

      const contextBefore = await client.authBrowserContext.findUniqueOrThrow({
        where: { id: candidate.contextId },
      });

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 1,
        deletedOperations: 1,
      });

      await expect(
        client.authSession.update({
          where: { id: sessionId },
          data: { creationOperationId: candidate.id },
        }),
      ).rejects.toMatchObject({
        code: 'P2003',
      });

      expect(
        await client.authOperation.findUnique({
          where: { id: candidate.id },
        }),
      ).toBeNull();

      expect(
        await client.authSession.findUniqueOrThrow({
          where: { id: sessionId },
        }),
      ).toEqual(sessionBefore);

      expect(
        await client.authBrowserContext.findUniqueOrThrow({
          where: { id: candidate.contextId },
        }),
      ).toEqual(contextBefore);

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });
    });

    it('revalidates an incoming reference committed after candidate discovery', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId);
      const client = databaseClient();

      const operationBefore = await client.authOperation.findUniqueOrThrow({
        where: { id: candidate.id },
      });

      const contextBefore = await client.authBrowserContext.findUniqueOrThrow({
        where: { id: candidate.contextId },
      });

      let discoveryCount = 0;
      let referenceCommitted = false;

      const racingClient = client.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const strings = Array.isArray(args) ? args[0] : args;

            const sql =
              typeof strings === 'object' &&
              strings !== null &&
              'strings' in strings &&
              Array.isArray(strings.strings)
                ? strings.strings.join('?')
                : Array.isArray(strings)
                  ? strings.join('?')
                  : '';

            const result = await query(args);

            if (
              sql.includes('SELECT o.id, o."contextId"') &&
              sql.includes('ORDER BY completion.terminal_at ASC')
            ) {
              discoveryCount += 1;

              expect(result).toEqual([
                {
                  id: candidate.id,
                  contextId: candidate.contextId,
                },
              ]);

              await client.authSession.update({
                where: { id: sessionId },
                data: { creationOperationId: candidate.id },
              });

              const committed = await client.authSession.findUniqueOrThrow({
                where: { id: sessionId },
              });

              expect(committed.creationOperationId).toBe(candidate.id);

              referenceCommitted = true;
            }

            return result;
          },
        },
      });

      const racingRetention = new AuthOperationRetentionService(
        racingClient as unknown as PrismaService,
      );

      await expect(
        racingRetention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 1,
        deletedOperations: 0,
        retainedChangedCandidates: 1,
        skippedBusyCandidates: 0,
      });

      expect(discoveryCount).toBe(1);
      expect(referenceCommitted).toBe(true);

      expect(
        await client.authOperation.findUniqueOrThrow({
          where: { id: candidate.id },
        }),
      ).toEqual(operationBefore);

      expect(
        await client.authBrowserContext.findUniqueOrThrow({
          where: { id: candidate.contextId },
        }),
      ).toEqual(contextBefore);

      const sessionAfter = await client.authSession.findUniqueOrThrow({
        where: { id: sessionId },
      });

      expect(sessionAfter.creationOperationId).toBe(candidate.id);

      await assertProtectedOperation(candidate.id);

      expect(
        await client.authSession.findUniqueOrThrow({
          where: { id: sessionId },
        }),
      ).toEqual(sessionAfter);
    });

    it('rejects a competing reference blocked by an uncommitted retention deletion', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId);
      const client = databaseClient();

      const sessionBefore = await client.authSession.findUniqueOrThrow({
        where: { id: sessionId },
      });

      const contextBefore = await client.authBrowserContext.findUniqueOrThrow({
        where: { id: candidate.contextId },
      });

      let signalDeleted!: () => void;
      let releaseDeletion!: () => void;
      let signalReferencePid!: (pid: number) => void;

      const deleted = new Promise<void>((resolve) => {
        signalDeleted = resolve;
      });

      const deletionRelease = new Promise<void>((resolve) => {
        releaseDeletion = resolve;
      });

      const referencePid = new Promise<number>((resolve) => {
        signalReferencePid = resolve;
      });

      let deletionObserved = false;
      let blockingObserved = false;
      let deletionBackendPid: number | undefined;

      const racingClient = client.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const strings = Array.isArray(args) ? args[0] : args;

            const sql =
              typeof strings === 'object' &&
              strings !== null &&
              'strings' in strings &&
              Array.isArray(strings.strings)
                ? strings.strings.join('?')
                : Array.isArray(strings)
                  ? strings.join('?')
                  : '';

            const result = await query(args);

            if (sql.includes('DELETE FROM "AuthOperation" AS o')) {
              expect(result).toEqual([{ id: candidate.id }]);

              const identity = (await query(
                Prisma.sql`SELECT pg_backend_pid() AS pid` as typeof args,
              )) as Array<{ pid: number }>;

              expect(identity).toHaveLength(1);
              expect(identity[0]!.pid).toBeGreaterThan(0);

              deletionBackendPid = identity[0]!.pid;
              deletionObserved = true;
              signalDeleted();

              await deletionRelease;
            }

            return result;
          },
        },
      });

      const racingRetention = new AuthOperationRetentionService(
        racingClient as unknown as PrismaService,
      );

      const cleanup = racingRetention.deleteExpiredCompletedOperations(1).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );

      let reference:
        Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;

      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

      const deadline = new Promise<never>((_, reject) => {
        deadlineTimer = setTimeout(
          () => reject(new Error('Deletion-first race deadline exceeded')),
          5000,
        );
      });

      try {
        await Promise.race([
          deleted,
          deadline,
          cleanup.then(() => {
            throw new Error('Cleanup finished before deletion barrier');
          }),
        ]);

        expect(deletionObserved).toBe(true);

        expect(
          await client.authOperation.findUnique({
            where: { id: candidate.id },
          }),
        ).not.toBeNull();

        reference = client
          .$transaction(
            async (tx) => {
              await tx.$executeRaw`SET LOCAL lock_timeout = '8s'`;

              const rows = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;

              expect(rows).toHaveLength(1);
              signalReferencePid(rows[0]!.pid);

              await tx.authSession.update({
                where: { id: sessionId },
                data: { creationOperationId: candidate.id },
              });
            },
            {
              maxWait: 5000,
              timeout: 10000,
              isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            },
          )
          .then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
          );

        const pid = await Promise.race([
          referencePid,
          deadline,
          reference.then(() => {
            throw new Error('Reference finished before blocking observation');
          }),
        ]);

        expect(deletionBackendPid).toBeDefined();
        expect(pid).not.toBe(deletionBackendPid);

        for (let attempt = 0; attempt < 100; attempt += 1) {
          const rows = await client.$queryRaw<Array<{ blocked: boolean }>>`
            SELECT ${deletionBackendPid}::integer =
              ANY(pg_blocking_pids(${pid}::integer))
              AS blocked
          `;

          if (rows[0]?.blocked === true) {
            blockingObserved = true;
            break;
          }

          await Promise.race([
            new Promise<void>((resolve) => setTimeout(resolve, 20)),
            deadline,
          ]);
        }

        expect(blockingObserved).toBe(true);

        releaseDeletion();

        const cleanupResult = await Promise.race([cleanup, deadline]);

        expect(cleanupResult).toMatchObject({
          ok: true,
          value: {
            discoveredCandidates: 1,
            deletedOperations: 1,
          },
        });

        const referenceResult = await Promise.race([reference, deadline]);

        expect(referenceResult).toMatchObject({
          ok: false,
          error: { code: 'P2003' },
        });
      } finally {
        releaseDeletion();

        if (deadlineTimer !== undefined) {
          clearTimeout(deadlineTimer);
        }

        await cleanup;

        if (reference !== undefined) {
          await reference;
        }
      }

      expect(deletionObserved).toBe(true);
      expect(blockingObserved).toBe(true);

      expect(
        await client.authOperation.findUnique({
          where: { id: candidate.id },
        }),
      ).toBeNull();

      expect(
        await client.authSession.findUniqueOrThrow({
          where: { id: sessionId },
        }),
      ).toEqual(sessionBefore);

      expect(
        await client.authBrowserContext.findUniqueOrThrow({
          where: { id: candidate.contextId },
        }),
      ).toEqual(contextBefore);

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });
    }, 30000);

    it('deletes only an eligible operation and is idempotent', async () => {
      const candidate = await createCandidate();
      const contextId = candidate.contextId;

      await expect(retention.dryRun(1)).resolves.toMatchObject({
        observational: true,
        eligibleCandidates: 1,
        batchLimit: 1,
      });
      expect(
        await databaseClient().authOperation.findUnique({
          where: { id: candidate.id },
          select: { id: true },
        }),
      ).toEqual({ id: candidate.id });

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 1,
        deletedOperations: 1,
        skippedBusyCandidates: 0,
      });
      expect(
        await databaseClient().authOperation.findUnique({
          where: { id: candidate.id },
          select: { id: true },
        }),
      ).toBeNull();
      expect(
        await databaseClient().authBrowserContext.findUnique({
          where: { id: contextId },
          select: { id: true },
        }),
      ).toEqual({ id: contextId });

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });
    });

    it.each(['before', 'after', 'server-after'] as const)(
      'rolls back retention deletion on injected %s-delete failure',
      async (phase) => {
        const candidate = await createCandidate();
        const unrelated = await createCandidate();

        const client = databaseClient();

        const readOperation = (id: string) =>
          client.authOperation.findUnique({
            where: { id },
          });

        const readContext = (id: string) =>
          client.authBrowserContext.findUnique({
            where: { id },
          });

        const original = await readOperation(candidate.id);
        const originalContext = await readContext(candidate.contextId);
        const unrelatedOriginal = await readOperation(unrelated.id);
        const unrelatedContext = await readContext(unrelated.contextId);

        expect(original).not.toBeNull();
        expect(originalContext).not.toBeNull();
        expect(unrelatedOriginal).not.toBeNull();
        expect(unrelatedContext).not.toBeNull();

        const operationsBefore = await client.authOperation.findMany({
          orderBy: { id: 'asc' },
        });

        const contextsBefore = await client.authBrowserContext.findMany({
          orderBy: { id: 'asc' },
        });

        let injected = false;
        let actualDeletionExecuted = false;
        let serverError: unknown;
        let transactionIdentityVerified = false;
        let transactionVisibilityVerified = false;
        let affectedId: string | null = null;

        const failingClient = client.$extends({
          query: {
            async $queryRaw({ args, query }) {
              const strings = Array.isArray(args) ? args[0] : args;

              const sql =
                typeof strings === 'object' &&
                strings !== null &&
                'strings' in strings &&
                Array.isArray(strings.strings)
                  ? strings.strings.join('?')
                  : Array.isArray(strings)
                    ? strings.join('?')
                    : '';

              const isDeletion = sql.includes(
                'DELETE FROM "AuthOperation" AS o',
              );

              if (!isDeletion) {
                return query(args);
              }

              if (phase === 'before') {
                injected = true;
                throw new Error('Synthetic retention rollback failure');
              }

              const identityBefore =
                phase === 'server-after'
                  ? ((await query(
                      Prisma.sql`
                        SELECT pg_backend_pid() AS pid,
                          pg_current_xact_id()::text AS xid
                      ` as typeof args,
                    )) as Array<{ pid: number; xid: string }>)
                  : undefined;

              const result = await query(args);

              expect(result).toHaveLength(1);

              const rows = result as Array<{ id: string }>;

              expect([candidate.id, unrelated.id]).toContain(rows[0]?.id);

              affectedId = rows[0]!.id;
              actualDeletionExecuted = true;
              injected = true;

              if (phase === 'server-after') {
                try {
                  const identityAfter = (await query(
                    Prisma.sql`
                      SELECT pg_backend_pid() AS pid,
                        pg_current_xact_id()::text AS xid
                    ` as typeof args,
                  )) as Array<{ pid: number; xid: string }>;

                  expect(identityBefore).toHaveLength(1);
                  expect(identityAfter).toEqual(identityBefore);
                  expect(identityAfter[0]!.pid).toBeGreaterThan(0);
                  expect(identityAfter[0]!.xid).toMatch(/^[0-9]+$/);

                  transactionIdentityVerified = true;

                  const visibility = (await query(
                    Prisma.sql`
                      SELECT EXISTS (
                        SELECT 1 FROM "AuthOperation"
                        WHERE id = ${affectedId}::uuid
                      ) AS visible
                    ` as typeof args,
                  )) as Array<{ visible: boolean }>;

                  expect(visibility).toEqual([{ visible: false }]);
                  expect(await readOperation(affectedId)).not.toBeNull();

                  transactionVisibilityVerified = true;

                  await query(Prisma.sql`SELECT 1 / 0` as typeof args);
                } catch (error) {
                  serverError = error;
                  throw error;
                }

                throw new Error('Expected PostgreSQL division-by-zero failure');
              }

              throw new Error('Synthetic retention rollback failure');
            },
          },
        });

        const failingRetention = new AuthOperationRetentionService(
          failingClient as unknown as PrismaService,
        );

        await expect(
          failingRetention.deleteExpiredCompletedOperations(1),
        ).rejects.toThrow();

        expect(injected).toBe(true);
        expect(actualDeletionExecuted).toBe(phase !== 'before');

        expect(transactionIdentityVerified).toBe(phase === 'server-after');

        expect(transactionVisibilityVerified).toBe(phase === 'server-after');

        if (phase === 'server-after') {
          expect(serverError).toBeInstanceOf(
            Prisma.PrismaClientKnownRequestError,
          );

          expect(serverError).toMatchObject({
            code: 'P2010',
            meta: {
              driverAdapterError: {
                cause: {
                  originalCode: '22012',
                },
              },
            },
          });
        } else {
          expect(serverError).toBeUndefined();
        }

        if (phase !== 'before') {
          expect([candidate.id, unrelated.id]).toContain(affectedId);
        } else {
          expect(affectedId).toBeNull();
        }

        expect(await readOperation(candidate.id)).toEqual(original);
        expect(await readContext(candidate.contextId)).toEqual(originalContext);

        expect(await readOperation(unrelated.id)).toEqual(unrelatedOriginal);

        expect(await readContext(unrelated.contextId)).toEqual(
          unrelatedContext,
        );

        expect(
          await client.authOperation.findMany({
            orderBy: { id: 'asc' },
          }),
        ).toEqual(operationsBefore);

        expect(
          await client.authBrowserContext.findMany({
            orderBy: { id: 'asc' },
          }),
        ).toEqual(contextsBefore);

        await expect(
          retention.deleteExpiredCompletedOperations(2),
        ).resolves.toMatchObject({
          discoveredCandidates: 2,
          deletedOperations: 2,
        });

        expect(await readOperation(candidate.id)).toBeNull();
        expect(await readOperation(unrelated.id)).toBeNull();

        expect(await readContext(candidate.contextId)).toEqual(originalContext);

        expect(await readContext(unrelated.contextId)).toEqual(
          unrelatedContext,
        );

        await expect(
          retention.deleteExpiredCompletedOperations(2),
        ).resolves.toMatchObject({
          discoveredCandidates: 0,
          deletedOperations: 0,
        });
      },
    );

    it.each(['55P03', '40001'] as const)(
      'rolls back SQLSTATE %s and continues the bounded batch',
      async (sqlstate) => {
        const conflictTestClient = prisma;
        if (!conflictTestClient) {
          throw new Error('PostgreSQL test client not initialized');
        }

        const first = await createCandidate();
        const second = await createCandidate();

        const firstBefore = await conflictTestClient.authOperation.findUnique({
          where: { id: first.id },
        });
        const secondBefore = await conflictTestClient.authOperation.findUnique({
          where: { id: second.id },
        });

        expect(firstBefore).not.toBeNull();
        expect(secondBefore).not.toBeNull();

        const contextsBefore =
          await conflictTestClient.authBrowserContext.findMany({
            orderBy: { id: 'asc' },
          });

        const attemptedIds: string[] = [];
        let affectedId: string | undefined;
        let serverError: unknown;

        const conflictingClient = conflictTestClient.$extends({
          query: {
            async $queryRaw({ args, query }) {
              const strings = Array.isArray(args) ? args[0] : args;

              const sql =
                typeof strings === 'object' &&
                strings !== null &&
                'strings' in strings &&
                Array.isArray(strings.strings)
                  ? strings.strings.join('?')
                  : Array.isArray(strings)
                    ? strings.join('?')
                    : '';

              if (!sql.includes('DELETE FROM "AuthOperation" AS o')) {
                return query(args);
              }

              const result = await query(args);

              expect(result).toHaveLength(1);

              const rows = result as Array<{ id: string }>;
              const id = rows[0]!.id;

              expect([first.id, second.id]).toContain(id);

              attemptedIds.push(id);

              if (affectedId !== undefined) {
                return result;
              }

              affectedId = id;

              const visibility = (await query(
                Prisma.sql`
                  SELECT EXISTS (
                    SELECT 1 FROM "AuthOperation"
                    WHERE id = ${id}::uuid
                  ) AS visible
                ` as typeof args,
              )) as Array<{ visible: boolean }>;

              expect(visibility).toEqual([{ visible: false }]);

              try {
                if (sqlstate === '55P03') {
                  await query(
                    Prisma.sql`
                      DO $conflict$
                      BEGIN
                        RAISE EXCEPTION
                          USING ERRCODE = '55P03',
                          MESSAGE = 'Synthetic retention lock conflict';
                      END
                      $conflict$;
                    ` as typeof args,
                  );
                } else {
                  await query(
                    Prisma.sql`
                      DO $conflict$
                      BEGIN
                        RAISE EXCEPTION
                          USING ERRCODE = '40001',
                          MESSAGE = 'Synthetic retention serialization conflict';
                      END
                      $conflict$;
                    ` as typeof args,
                  );
                }
              } catch (error) {
                serverError = error;
                throw error;
              }

              throw new Error('Expected PostgreSQL transient error');
            },
          },
        });

        const conflictingRetention = new AuthOperationRetentionService(
          conflictingClient as unknown as PrismaService,
        );

        const result =
          await conflictingRetention.deleteExpiredCompletedOperations(2);

        expect(result).toMatchObject({
          discoveredCandidates: 2,
          deletedOperations: 1,
          skippedBusyCandidates: 1,
          retainedChangedCandidates: 0,
        });

        expect(serverError).toBeInstanceOf(
          Prisma.PrismaClientKnownRequestError,
        );

        const known = serverError as Prisma.PrismaClientKnownRequestError;

        const adapterCode = (
          known.meta?.driverAdapterError as
            | {
                cause?: { originalCode?: string };
              }
            | undefined
        )?.cause?.originalCode;

        expect(adapterCode ?? known.meta?.code).toBe(sqlstate);

        expect(attemptedIds).toHaveLength(2);
        expect(new Set(attemptedIds).size).toBe(2);
        expect(affectedId).toBe(attemptedIds[0]);

        const failedCandidate = affectedId === first.id ? first : second;

        const successfulCandidate = affectedId === first.id ? second : first;

        const failedBefore =
          affectedId === first.id ? firstBefore : secondBefore;

        expect(
          await conflictTestClient.authOperation.findUnique({
            where: { id: failedCandidate.id },
          }),
        ).toEqual(failedBefore);

        expect(
          await conflictTestClient.authOperation.findUnique({
            where: { id: successfulCandidate.id },
          }),
        ).toBeNull();

        expect(
          await conflictTestClient.authBrowserContext.findMany({
            orderBy: { id: 'asc' },
          }),
        ).toEqual(contextsBefore);

        expect(
          await retention.deleteExpiredCompletedOperations(2),
        ).toMatchObject({
          discoveredCandidates: 1,
          deletedOperations: 1,
          skippedBusyCandidates: 0,
          retainedChangedCandidates: 0,
        });

        expect(
          await retention.deleteExpiredCompletedOperations(2),
        ).toMatchObject({
          discoveredCandidates: 0,
          deletedOperations: 0,
        });
      },
      30000,
    );

    it('concurrent cleanup invocations preserve single deletion', async () => {
      const candidate = await createCandidate();

      const client = databaseClient();

      const originalContext = await client.authBrowserContext.findUnique({
        where: { id: candidate.contextId },
      });

      expect(originalContext).not.toBeNull();

      const results = await Promise.all([
        retention.deleteExpiredCompletedOperations(1),
        retention.deleteExpiredCompletedOperations(1),
      ]);

      expect(
        results.reduce((total, result) => total + result.deletedOperations, 0),
      ).toBe(1);

      expect(
        await client.authOperation.findUnique({
          where: { id: candidate.id },
        }),
      ).toBeNull();

      expect(
        await client.authBrowserContext.findUnique({
          where: { id: candidate.contextId },
        }),
      ).toEqual(originalContext);

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });
    });

    it('forces both cleanup invocations to discover the same candidate and preserves an ineligible control', async () => {
      const candidate = await createCandidate();

      const controlContextId = await createContext();

      const controlId = await createOperation({
        contextId: controlContextId,
        kind: 'EMAIL_LOGIN',
        status: 'PREPARED',
      });

      const client = databaseClient();

      const controlBefore = await client.authOperation.findUnique({
        where: { id: controlId },
      });

      const contextsBefore = await client.authBrowserContext.findMany({
        orderBy: { id: 'asc' },
      });

      expect(controlBefore).not.toBeNull();

      let discoveries = 0;
      let releaseDiscovery!: () => void;

      const discoveryBarrier = new Promise<void>((resolve) => {
        releaseDiscovery = resolve;
      });

      const discoveredIds: string[][] = [];

      const synchronizedClient = client.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const strings = Array.isArray(args) ? args[0] : args;

            const sql =
              typeof strings === 'object' &&
              strings !== null &&
              'strings' in strings &&
              Array.isArray(strings.strings)
                ? strings.strings.join('?')
                : Array.isArray(strings)
                  ? strings.join('?')
                  : '';

            const result = await query(args);

            if (
              sql.includes('SELECT o.id, o."contextId"') &&
              sql.includes('ORDER BY completion.terminal_at')
            ) {
              const rows = result as Array<{ id: string }>;

              discoveredIds.push(rows.map((row) => row.id));
              discoveries += 1;

              if (discoveries === 2) {
                releaseDiscovery();
              }

              await discoveryBarrier;
            }

            return result;
          },
        },
      });

      const synchronizedRetention = new AuthOperationRetentionService(
        synchronizedClient as unknown as PrismaService,
      );

      const invocations = [
        synchronizedRetention.deleteExpiredCompletedOperations(1),
        synchronizedRetention.deleteExpiredCompletedOperations(1),
      ];

      let timeout: ReturnType<typeof setTimeout> | undefined;

      try {
        const results = await Promise.race([
          Promise.all(invocations),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              reject(new Error('Retention discovery barrier timed out'));
            }, 5000);
          }),
        ]);

        expect(discoveries).toBe(2);
        expect(discoveredIds).toEqual([[candidate.id], [candidate.id]]);

        expect(results.map((result) => result.discoveredCandidates)).toEqual([
          1, 1,
        ]);

        expect(
          results.reduce(
            (total, result) => total + result.deletedOperations,
            0,
          ),
        ).toBe(1);

        expect(
          results.reduce(
            (total, result) =>
              total +
              result.skippedBusyCandidates +
              result.retainedChangedCandidates,
            0,
          ),
        ).toBe(1);
      } finally {
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }

        releaseDiscovery();
        await Promise.allSettled(invocations);
      }

      expect(
        await client.authOperation.findUnique({
          where: { id: candidate.id },
        }),
      ).toBeNull();

      expect(
        await client.authOperation.findUnique({
          where: { id: controlId },
        }),
      ).toEqual(controlBefore);

      expect(
        await client.authBrowserContext.findMany({
          orderBy: { id: 'asc' },
        }),
      ).toEqual(contextsBefore);

      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });

      expect(
        await client.authOperation.findUnique({
          where: { id: controlId },
        }),
      ).toEqual(controlBefore);
    }, 30000);

    it('concurrent bounded cleanup remains idempotent across multiple candidates', async () => {
      const candidates = await Promise.all([
        createCandidate(),
        createCandidate(),
        createCandidate(),
      ]);

      const client = databaseClient();

      const contextsBefore = await client.authBrowserContext.findMany({
        orderBy: { id: 'asc' },
      });

      const results = await Promise.all([
        retention.deleteExpiredCompletedOperations(3),
        retention.deleteExpiredCompletedOperations(3),
      ]);

      const initiallyDeleted = results.reduce(
        (total, result) => total + result.deletedOperations,
        0,
      );

      expect(initiallyDeleted).toBeGreaterThan(0);
      expect(initiallyDeleted).toBeLessThanOrEqual(3);

      const remaining = await retention.deleteExpiredCompletedOperations(3);

      expect(initiallyDeleted + remaining.deletedOperations).toBe(3);

      for (const candidate of candidates) {
        expect(
          await client.authOperation.findUnique({
            where: { id: candidate.id },
          }),
        ).toBeNull();
      }

      expect(
        await client.authBrowserContext.findMany({
          orderBy: { id: 'asc' },
        }),
      ).toEqual(contextsBefore);

      await expect(
        retention.deleteExpiredCompletedOperations(3),
      ).resolves.toMatchObject({
        discoveredCandidates: 0,
        deletedOperations: 0,
      });
    });

    it('deletes a valid unreferenced cancellation', async () => {
      const candidate = await createCandidate('GOOGLE_CHALLENGE', 'CANCELLED');

      const result = await retention.deleteExpiredCompletedOperations(1);

      expect(result.deletedOperations).toBe(1);
      expect(
        await databaseClient().authOperation.findUnique({
          where: { id: candidate.id },
          select: { id: true },
        }),
      ).toBeNull();
    });

    it('retains a candidate referenced by AuthSession.creationOperationId', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId, candidate.id);

      await assertProtectedOperation(candidate.id);
      expect(
        await databaseClient().authSession.findUnique({
          where: { id: sessionId },
          select: { creationOperationId: true },
        }),
      ).toEqual({
        creationOperationId: candidate.id,
      });
      expect(
        await databaseClient().user.findUnique({
          where: { id: userId },
          select: { id: true },
        }),
      ).toEqual({ id: userId });
    });

    it('retains a candidate referenced by refresh-token history', async () => {
      const candidate = await createCandidate();
      const userId = await createUser();
      const sessionId = await createSession(userId);
      const historyId = randomUUID();
      refreshHistoryIds.push(historyId);

      await databaseClient().authRefreshTokenHistory.create({
        data: {
          id: historyId,
          sessionId,
          tokenHash: hex(),
          consumedAt: new Date(databaseNowMs),
          refreshCookieSlot: hex(),
          refreshGeneration: 0n,
          rotationOperationId: candidate.id,
        },
      });

      await assertProtectedOperation(candidate.id);
      expect(
        await databaseClient().authRefreshTokenHistory.findUnique({
          where: { id: historyId },
          select: { rotationOperationId: true },
        }),
      ).toEqual({
        rotationOperationId: candidate.id,
      });
    });

    it('retains a candidate referenced by a Google challenge operation', async () => {
      const candidate = await createCandidate('GOOGLE_CHALLENGE', 'CANCELLED');
      const challengeId = await createGoogleChallenge(candidate.id);

      await assertProtectedOperation(candidate.id);
      expect(
        await databaseClient().authGoogleChallenge.findUnique({
          where: { id: challengeId },
          select: { operationId: true },
        }),
      ).toEqual({ operationId: candidate.id });
    });

    it('retains a candidate referenced by Google challenge consumption', async () => {
      const candidateContext = await createContext();
      const candidate = await createOperation({
        contextId: candidateContext,
        kind: 'GOOGLE_LOGIN',
        status: 'CANCELLED',
      });
      const issuerContext = await createContext();
      const issuer = await createOperation({
        contextId: issuerContext,
        kind: 'GOOGLE_CHALLENGE',
        status: 'PREPARED',
      });
      const challengeId = await createGoogleChallenge(issuer, candidate);

      await assertProtectedOperation(candidate);
      expect(
        await databaseClient().authGoogleChallenge.findUnique({
          where: { id: challengeId },
          select: { consumptionOperationId: true },
        }),
      ).toEqual({
        consumptionOperationId: candidate,
      });
    });

    it('retains a candidate referenced by a Google enrollment', async () => {
      const candidate = await createCandidate();
      const enrollmentId = randomUUID();
      enrollmentIds.push(enrollmentId);

      await databaseClient().authGoogleEnrollment.create({
        data: {
          id: enrollmentId,
          tokenHash: hex(),
          browserBindingHash: hex(),
          subject: `retention-${randomUUID()}`,
          email: `retention-${randomUUID()}@example.invalid`,
          emailOwnership: 'GOOGLE_AUTHORITATIVE',
          createdAt: new Date(databaseNowMs),
          expiresAt: new Date(databaseNowMs + 5 * 60_000),
          consumedAt: null,
          operationId: candidate.id,
          cookieSlot: hex(),
        },
      });

      await assertProtectedOperation(candidate.id);
      expect(
        await databaseClient().authGoogleEnrollment.findUnique({
          where: { id: enrollmentId },
          select: { operationId: true },
        }),
      ).toEqual({ operationId: candidate.id });
    });

    it('retains a candidate referenced by a durable preparation request', async () => {
      const candidate = await createCandidate();

      await databaseClient().authPreparationRequest.create({
        data: {
          contextId: candidate.contextId,
          requestId: randomUUID(),
          contextRevision: 1n,
          kind: 'EMAIL_LOGIN',
          status: 'PREPARED',
          operationId: candidate.id,
          createdAt: new Date(databaseNowMs),
          cancelledAt: null,
        },
      });

      await assertProtectedOperation(candidate.id);
    });

    it('retains a successor referenced by a predecessor handoff', async () => {
      const candidate = await createCandidate();
      const predecessorId = await createOperation({
        contextId: candidate.contextId,
        kind: 'GOOGLE_LOGIN',
        status: 'HANDED_OFF',
        successorOperationId: candidate.id,
      });
      predecessorOperationIds.push(predecessorId);

      await assertProtectedOperation(candidate.id);
      expect(
        await databaseClient().authOperation.findUnique({
          where: { id: predecessorId },
          select: { successorOperationId: true },
        }),
      ).toEqual({
        successorOperationId: candidate.id,
      });
    });

    it('does not delete a recovery candidate while its context is locked', async () => {
      const candidate = await createCandidate();
      let contextLockAcquired = () => {};
      let releaseContextLock = () => {};
      const contextLocked = new Promise<void>((resolve) => {
        contextLockAcquired = resolve;
      });
      const waitForRelease = new Promise<void>((resolve) => {
        releaseContextLock = resolve;
      });

      const lockTransaction = databaseClient().$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM "AuthBrowserContext"
            WHERE id = ${candidate.contextId}::uuid
            FOR UPDATE
          `;

          expect(rows).toHaveLength(1);
          contextLockAcquired();
          await waitForRelease;
        },
        { timeout: 10_000 },
      );

      await contextLocked;

      try {
        await expect(
          retention.deleteExpiredCompletedOperations(1),
        ).resolves.toMatchObject({
          discoveredCandidates: 1,
          deletedOperations: 0,
          skippedBusyCandidates: 1,
        });
      } finally {
        releaseContextLock();
      }

      await lockTransaction;
      await expect(
        retention.deleteExpiredCompletedOperations(1),
      ).resolves.toMatchObject({
        deletedOperations: 1,
      });
    });

    it('does not let 500 protected old rows starve an eligible candidate', async () => {
      if (!prisma) {
        throw new Error('Retention test database unavailable.');
      }

      const blockedCount = 500;
      const nowMs = await databaseNow();
      const createdAt = new Date(nowMs - 32 * DAY_MS);
      const expiresAt = new Date(createdAt.getTime() + DAY_MS);
      const resolvedAt = new Date(createdAt.getTime() + 120_000);
      const contexts = Array.from({ length: blockedCount + 1 }, () => {
        const id = randomUUID();
        contextIds.push(id);
        return {
          id,
          credentialHash: hex(),
          cookieSlot: hex(),
          status: 'EXPIRED' as const,
          revision: 1n,
          createdAt,
          updatedAt: createdAt,
          expiresAt: new Date(createdAt.getTime() + 30 * DAY_MS),
        };
      });
      const operations = contexts.map((context) => {
        const id = randomUUID();
        operationIds.push(id);
        return {
          id,
          contextId: context.id,
          kind: 'EMAIL_LOGIN' as const,
          status: 'FAILED' as const,
          recoveryTokenHash: hex(),
          recoveryCookieSlot: hex(),
          expectedContextRevision: 1n,
          createdAt,
          updatedAt: createdAt,
          expiresAt,
          credentialConfirmedAt: new Date(createdAt.getTime() + 60_000),
          resolvedAt,
        };
      });
      const preparations = operations
        .slice(0, blockedCount)
        .map((operation, index) => {
          const context = contexts[index];

          if (!context) {
            throw new Error('Retention fixture context unavailable.');
          }

          return {
            contextId: context.id,
            requestId: randomUUID(),
            contextRevision: 1n,
            kind: 'EMAIL_LOGIN' as const,
            status: 'PREPARED' as const,
            operationId: operation.id,
            createdAt,
            cancelledAt: null,
          };
        });

      await prisma.$transaction(async (tx) => {
        await tx.authBrowserContext.createMany({
          data: contexts,
        });
        await tx.authOperation.createMany({
          data: operations,
        });
        await tx.authPreparationRequest.createMany({
          data: preparations,
        });
      });

      const dryRun = await retention.dryRun(1);

      expect(dryRun.eligibleCandidates).toBe(1);
      expect(dryRun.batchLimitReached).toBe(true);
      expect(dryRun.observational).toBe(true);
    });
  },
);

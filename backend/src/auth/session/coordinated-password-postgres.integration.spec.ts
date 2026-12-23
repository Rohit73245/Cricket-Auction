import { CoordinatedSessionInspectionService } from './coordinated-session-inspection.service.js';
import { CoordinatedRevocationService } from './coordinated-revocation.service.js';
import { AuthLogoutStatusService } from '../operation/auth-logout-status.service.js';
import { AuthOperationStatusService } from '../operation/auth-operation-status.service.js';

import { AuthLostResponseRecoveryService } from '../operation/auth-lost-response-recovery.service.js';

import { AuthSessionAcknowledgementService } from '../operation/auth-session-acknowledgement.service.js';

import { CoordinatedRefreshService } from './coordinated-refresh.service.js';
import { CoordinatedDurableLogoutService } from './coordinated-durable-logout.service.js';
import { CoordinatedExpiredLogoutResolutionService } from './coordinated-expired-logout-resolution.service.js';
import { verifyLockedRestorationSuccessor } from './coordinated-restoration-successor.policy.js';

import { SessionRefreshRateLimitService } from '../rate-limit/session-refresh-rate-limit.service.js';
import { HttpException } from '@nestjs/common';
import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHash, randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../../../generated/prisma/client.js';

import type { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { BrowserContextPersistenceService } from '../browser-context/browser-context-persistence.service.js';

import { AuthOperationPersistenceService } from '../operation/auth-operation-persistence.service.js';

import { SessionCreationService } from './session-creation.service.js';

import { RefreshTokenService } from './refresh-token.service.js';

import { GoogleChallengeSecretService } from '../google/google-challenge-secret.service.js';

import { GoogleChallengeIssuanceService } from '../google/google-challenge-issuance.service.js';

import { GoogleChallengeAcknowledgementService } from '../google/google-challenge-acknowledgement.service.js';

import { CoordinatedGoogleChallengeConsumptionService } from '../google/coordinated-google-challenge-consumption.service.js';

import { verifySyntheticGoogleIdentity } from '../google/verified-google-identity.test-helper.js';

import { OneTimeTokenService } from '../token/one-time-token.service.js';
import { resetPasswordLocked } from '../token/password-reset-mutation.policy.js';
import {
  configureSessionTransaction,
  lockSessionUser,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

const EXPECTED_DATABASE = 'cricket_auth_checkpoint18_e6f28ad1c8811b3b';

const EXPECTED_OID = 59882;

const TTL_SECONDS = 2_592_000;

const PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 1).toString('base64').replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 2).toString('base64').replace(/=+$/, '');

const DIFFERENT_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 3).toString('base64').replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 4).toString('base64').replace(/=+$/, '');

const enabled = process.env.CHECKPOINT18_POSTGRES_TEST === '1';

describe.skipIf(!enabled)(
  'Coordinated password session PostgreSQL integration',
  () => {
    let prisma: PrismaClient;

    let contexts: BrowserContextPersistenceService;

    let operations: AuthOperationPersistenceService;

    let sessions: SessionCreationService;

    let verifiedDatabase = false;

    const userIds: string[] = [];
    const contextIds: string[] = [];
    const throttleKeys: string[] = [];

    beforeAll(async () => {
      const url = process.env.CHECKPOINT18_DATABASE_URL;

      if (!url) {
        throw new Error('Isolated database URL required.');
      }

      const parsed = new URL(url);

      if (
        parsed.protocol !== 'postgresql:' ||
        parsed.hostname !== 'localhost' ||
        parsed.port !== '5432' ||
        parsed.pathname !== '/' + EXPECTED_DATABASE
      ) {
        throw new Error('Unsafe integration database target.');
      }

      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: url,
        }),
      });

      const identity = await prisma.$queryRaw<
        Array<{ database: string; oid: number }>
      >`
        SELECT
          current_database()::text AS database,
          oid::integer AS oid
        FROM pg_database
        WHERE datname = current_database()
      `;

      if (
        identity.length !== 1 ||
        identity[0]?.database !== EXPECTED_DATABASE ||
        identity[0]?.oid !== EXPECTED_OID
      ) {
        throw new Error('Unexpected database identity.');
      }

      const timezoneRows = await prisma.$queryRaw<Array<{ timezone: string }>>`
        SELECT current_setting('TimeZone') AS timezone
      `;

      const expectedTimezone = process.env.CHECKPOINT18_EXPECTED_TIMEZONE;

      expect(timezoneRows).toHaveLength(1);

      if (expectedTimezone) {
        expect(timezoneRows[0]?.timezone).toBe(expectedTimezone);
      }

      console.log('VERIFIED_DATABASE_TIMEZONE', timezoneRows[0]?.timezone);

      verifiedDatabase = true;

      const database = prisma as unknown as PrismaService;

      const credentials = new BrowserContextCredentialService();

      contexts = new BrowserContextPersistenceService(database, credentials);

      operations = new AuthOperationPersistenceService(database, credentials);

      sessions = new SessionCreationService(
        database,
        new RefreshTokenService(),
        {
          refreshTokenTtlSeconds: TTL_SECONDS,
        } as ConstructorParameters<typeof SessionCreationService>[2],
      );
    }, 20_000);

    afterAll(async () => {
      if (!prisma) return;

      try {
        if (verifiedDatabase) {
          // Remove only fixtures created by this suite.
          // Break reciprocal operation/session references
          // before deleting either side.
          await prisma.$transaction(async (tx) => {
            await tx.authRefreshTokenHistory.deleteMany({
              where: {
                session: {
                  browserContextId: { in: contextIds },
                  userId: { in: userIds },
                },
              },
            });

            await tx.authOperation.updateMany({
              where: {
                contextId: { in: contextIds },
              },
              data: {
                sessionId: null,
                refreshOutcome: null,
              },
            });

            await tx.authSession.deleteMany({
              where: {
                browserContextId: { in: contextIds },
                userId: { in: userIds },
              },
            });

            const fixtureOperations = await tx.authOperation.findMany({
              where: {
                contextId: { in: contextIds },
              },
              select: { id: true },
            });

            await tx.authGoogleChallenge.deleteMany({
              where: {
                operationId: {
                  in: fixtureOperations.map((row) => row.id),
                },
              },
            });

            await tx.authPreparationRequest.deleteMany({
              where: {
                contextId: { in: contextIds },
              },
            });

            await tx.authOperation.deleteMany({
              where: {
                contextId: { in: contextIds },
              },
            });

            await tx.authBrowserContext.deleteMany({
              where: {
                id: { in: contextIds },
              },
            });

            await tx.authLoginThrottle.deleteMany({
              where: {
                key: { in: throttleKeys },
              },
            });

            await tx.user.deleteMany({
              where: {
                id: { in: userIds },
              },
            });
          });
        }
      } finally {
        await prisma.$disconnect();
      }
    }, 20_000);

    describe('Authoritative read-only session inspection PostgreSQL', () => {
      function inspection() {
        return new CoordinatedSessionInspectionService(
          prisma as unknown as PrismaService,
        );
      }

      function expiry() {
        return Math.floor(Date.now() / 1000) + 600;
      }

      async function snapshot(contextId: string, userId: string) {
        return {
          context: await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: contextId },
          }),
          user: await prisma.user.findUniqueOrThrow({
            where: { id: userId },
          }),
          sessions: await prisma.authSession.findMany({
            where: { userId },
            orderBy: { id: 'asc' },
          }),
          operations: await prisma.authOperation.findMany({
            where: { contextId },
            orderBy: { id: 'asc' },
          }),
          preparations: await prisma.authPreparationRequest.findMany({
            where: { contextId },
            orderBy: { requestId: 'asc' },
          }),
          history: await prisma.authRefreshTokenHistory.findMany({
            where: { session: { userId } },
            orderBy: { id: 'asc' },
          }),
        };
      }

      async function activeFixture() {
        const f = await fixture();
        const initial = await execute(f);

        const proof = {
          ...f.proof.context,
          expectedRevision: initial.contextRevision,
        };

        await acknowledgementService().acknowledge(
          {
            ...f.proof,
            context: proof,
          },
          initial.refreshToken,
          initial.refreshCookieSlot,
        );

        const identity = {
          userId: f.userId,
          sessionId: initial.sessionId,
          expiresAt: expiry(),
        };

        return {
          contextId: f.contextId,
          identity,
          proof,
        };
      }

      it('confirms an exact active session without changing persisted records', async () => {
        const f = await activeFixture();

        const before = await snapshot(f.contextId, f.identity.userId);

        await expect(
          inspection().inspect(f.identity, f.proof),
        ).resolves.toEqual({
          status: 'ACTIVE',
          userId: f.identity.userId,
          sessionId: f.identity.sessionId,
          contextRevision: f.proof.expectedRevision,
        });

        expect(await snapshot(f.contextId, f.identity.userId)).toEqual(before);
      }, 20_000);

      it('identifies revoked retained authority without changing persisted records', async () => {
        const f = await activeFixture();

        await prisma.authSession.update({
          where: { id: f.identity.sessionId },
          data: { revokedAt: new Date() },
        });

        const before = await snapshot(
          f.contextId,
          f.identity.userId,
        );

        const target = before.sessions.find(
          (session) => session.id === f.identity.sessionId,
        );

        expect(target).toMatchObject({
          isContextAuthoritative: true,
          authorityReleasedAtRevision: null,
        });

        await expect(
          inspection().inspect(f.identity, f.proof),
        ).resolves.toEqual({
          status: 'REVOKED_RECONCILIATION_REQUIRED',
          userId: f.identity.userId,
          sessionId: f.identity.sessionId,
          contextRevision: f.proof.expectedRevision,
        });

        expect(
          await snapshot(f.contextId, f.identity.userId),
        ).toEqual(before);
      }, 20_000);

      it('rejects incorrect revision and expired evidence for revoked retained authority', async () => {
        const f = await activeFixture();

        await prisma.authSession.update({
          where: { id: f.identity.sessionId },
          data: { revokedAt: new Date() },
        });

        const before = await snapshot(
          f.contextId,
          f.identity.userId,
        );

        await expect(
          inspection().inspect(f.identity, {
            ...f.proof,
            expectedRevision: f.proof.expectedRevision + 1n,
          }),
        ).rejects.toMatchObject({ status: 409 });

        await expect(
          inspection().inspect(
            { ...f.identity, expiresAt: 1 },
            f.proof,
          ),
        ).rejects.toMatchObject({ status: 409 });

        expect(
          await snapshot(f.contextId, f.identity.userId),
        ).toEqual(before);
      }, 20_000);

      it('rejects incorrect context revision, credentials and expired evidence without mutations', async () => {
        const f = await activeFixture();

        const before = await snapshot(f.contextId, f.identity.userId);

        await expect(
          inspection().inspect(f.identity, {
            ...f.proof,
            expectedRevision: f.proof.expectedRevision + 1n,
          }),
        ).rejects.toMatchObject({ status: 409 });

        await expect(
          inspection().inspect(f.identity, {
            ...f.proof,
            credential: new BrowserContextCredentialService().generate()
              .credential,
          }),
        ).rejects.toMatchObject({ status: 401 });

        await expect(
          inspection().inspect({ ...f.identity, expiresAt: 1 }, f.proof),
        ).rejects.toMatchObject({ status: 409 });

        expect(await snapshot(f.contextId, f.identity.userId)).toEqual(before);
      }, 20_000);

      it('rejects unresolved logout preparation without mutations', async () => {
        const f = await logoutSecurityFixture();

        const identity = {
          ...f.identity,
          expiresAt: expiry(),
        };

        const before = await snapshot(f.original.context.id, identity.userId);

        await expect(
          inspection().inspect(identity, f.proof.context),
        ).rejects.toMatchObject({ status: 409 });

        expect(await snapshot(f.original.context.id, identity.userId)).toEqual(
          before,
        );
      }, 20_000);

      it('rejects unacknowledged logout and confirms revocation only after acknowledgement', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();
        await f.assertCommitted();

        const committed = await f.snapshot();

        const identity = {
          ...f.identity,
          expiresAt: expiry(),
        };

        const proof = {
          ...f.proof.context,
          expectedRevision: committed.context.revision,
        };

        const before = await snapshot(committed.context.id, identity.userId);

        await expect(
          inspection().inspect(identity, proof),
        ).rejects.toMatchObject({ status: 409 });

        expect(await snapshot(committed.context.id, identity.userId)).toEqual(
          before,
        );

        await new AuthLogoutStatusService(
          prisma as unknown as PrismaService,
        ).acknowledge(f.proof);

        const acknowledged = await snapshot(
          committed.context.id,
          identity.userId,
        );

        await expect(inspection().inspect(identity, proof)).resolves.toEqual({
          status: 'REVOKED',
          userId: identity.userId,
          sessionId: identity.sessionId,
          contextRevision: proof.expectedRevision,
        });

        expect(await snapshot(committed.context.id, identity.userId)).toEqual(
          acknowledged,
        );
      }, 20_000);
    });

    describe('Coordinated password-reset compatibility', () => {
      async function resetFixture() {
        const target = await fixture();
        const result = await execute(target);
        const unrelated = await fixture();
        const unrelatedResult = await execute(unrelated);

        const generated = new OneTimeTokenService().generate('PASSWORD_RESET');

        const token = await prisma.authToken.create({
          data: {
            userId: target.userId,
            purpose: 'PASSWORD_RESET',
            tokenHash: generated.tokenHash,
            createdAt: new Date(Date.now() - 1000),
            expiresAt: new Date(Date.now() + 600000),
          },
        });

        const readSession = (id: string) =>
          prisma.authSession.findUniqueOrThrow({
            where: { id },
          });

        const readUser = () =>
          prisma.user.findUniqueOrThrow({
            where: { id: target.userId },
          });

        const readToken = () =>
          prisma.authToken.findUniqueOrThrow({
            where: { id: token.id },
          });

        const readContext = () =>
          prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: target.contextId },
          });

        const readOperation = () =>
          prisma.authOperation.findUniqueOrThrow({
            where: { id: target.operationId },
          });

        const snapshot = async () => ({
          user: await readUser(),
          token: await readToken(),
          session: await readSession(result.sessionId),
          unrelated: await readSession(unrelatedResult.sessionId),
          context: await readContext(),
          operation: await readOperation(),
          history: await prisma.authRefreshTokenHistory.findMany({
            where: { sessionId: result.sessionId },
            orderBy: { id: 'asc' },
          }),
        });

        const reset = (hash = generated.tokenHash, forceRollback = false) =>
          prisma.$transaction(async (tx) => {
            await configureSessionTransaction(tx);

            expect(await lockSessionUser(tx, target.userId)).toBe(true);

            const outcome = await resetPasswordLocked(
              tx,
              target.userId,
              hash,
              DIFFERENT_PASSWORD_HASH,
            );

            if (forceRollback) {
              expect(outcome).toEqual({ kind: 'RESET' });
              throw new Error('Synthetic password reset rollback');
            }

            return outcome;
          }, SESSION_TRANSACTION_OPTIONS);

        const createLegacySession = async () => {
          const now = new Date();

          return prisma.authSession.create({
            data: {
              userId: target.userId,
              refreshTokenHash: createHash('sha256')
                .update(randomUUID())
                .digest('hex'),
              createdAt: now,
              updatedAt: now,
              lastUsedAt: now,
              expiresAt: new Date(now.getTime() + TTL_SECONDS * 1000),
            },
          });
        };

        return {
          target,
          result,
          token,
          readSession,
          snapshot,
          reset,
          createLegacySession,
        };
      }

      it('revokes coordinated and legacy sessions atomically', async () => {
        const f = await resetFixture();
        const legacy = await f.createLegacySession();
        const before = await f.snapshot();

        expect(await f.reset()).toEqual({ kind: 'RESET' });

        const after = await f.snapshot();

        expect(after.user.passwordHash).toBe(DIFFERENT_PASSWORD_HASH);

        expect(after.token.usedAt).toBeInstanceOf(Date);
        expect(after.session.revokedAt).toBeInstanceOf(Date);

        expect(after.session).toEqual({
          ...before.session,
          revokedAt: after.session.revokedAt,
          updatedAt: after.session.updatedAt,
        });

        const legacyAfter = await f.readSession(legacy.id);

        expect(legacyAfter.revokedAt).toEqual(after.session.revokedAt);

        expect(legacyAfter).toEqual({
          ...legacy,
          revokedAt: legacyAfter.revokedAt,
          updatedAt: legacyAfter.updatedAt,
        });

        expect(after.unrelated).toEqual(before.unrelated);
        expect(after.context).toEqual(before.context);
        expect(after.operation).toEqual(before.operation);
        expect(after.history).toEqual(before.history);
      });

      it('preserves all evidence for an unknown reset token', async () => {
        const f = await resetFixture();
        const before = await f.snapshot();

        const unknown = new OneTimeTokenService().generate('PASSWORD_RESET');

        expect(await f.reset(unknown.tokenHash)).toEqual({
          kind: 'INVALID',
        });

        expect(await f.snapshot()).toEqual(before);
      });

      it('preserves all evidence for an expired reset token', async () => {
        const f = await resetFixture();

        await prisma.authToken.update({
          where: { id: f.token.id },
          data: {
            createdAt: new Date(Date.now() - 60000),
            expiresAt: new Date(Date.now() - 1000),
          },
        });

        const before = await f.snapshot();

        expect(await f.reset()).toEqual({ kind: 'INVALID' });
        expect(await f.snapshot()).toEqual(before);
      });

      it('preserves all evidence for a consumed reset token', async () => {
        const f = await resetFixture();

        await prisma.authToken.update({
          where: { id: f.token.id },
          data: { usedAt: new Date() },
        });

        const before = await f.snapshot();

        expect(await f.reset()).toEqual({ kind: 'INVALID' });
        expect(await f.snapshot()).toEqual(before);
      });

      it('rolls back password token and session mutations together', async () => {
        const f = await resetFixture();
        const legacy = await f.createLegacySession();
        const before = await f.snapshot();

        await expect(f.reset(undefined, true)).rejects.toThrow(
          'Synthetic password reset rollback',
        );

        expect(await f.snapshot()).toEqual(before);
        expect(await f.readSession(legacy.id)).toEqual(legacy);

        expect(await f.reset()).toEqual({ kind: 'RESET' });
      });

      it('preserves a new session when the old reset token is reused', async () => {
        const f = await resetFixture();

        expect(await f.reset()).toEqual({ kind: 'RESET' });

        const newer = await f.createLegacySession();
        const before = await f.snapshot();

        expect(await f.reset()).toEqual({ kind: 'INVALID' });

        expect(await f.snapshot()).toEqual(before);
        expect(await f.readSession(newer.id)).toEqual(newer);
        expect(newer.revokedAt).toBeNull();
      });
    });

    describe('Durable preparation PostgreSQL transactions', () => {
      async function durableFixture() {
        const prepared = await contexts.prepare();
        contextIds.push(prepared.id);

        const confirmed = await contexts.confirm(
          prepared.cookieSlot,
          prepared.credential,
        );

        const proof = {
          cookieSlot: prepared.cookieSlot,
          credential: prepared.credential,
          expectedRevision: confirmed.revision,
        };

        const requestId = randomUUID();

        const prepare = () =>
          operations.prepareDurable(proof, 'EMAIL_LOGIN', requestId);

        const request = () =>
          prisma.authPreparationRequest.findUniqueOrThrow({
            where: {
              contextId_requestId: {
                contextId: prepared.id,
                requestId,
              },
            },
          });

        return {
          prepared,
          proof,
          requestId,
          prepare,
          request,
        };
      }

      function cancelDurable(f: Awaited<ReturnType<typeof durableFixture>>) {
        return operations.cancelDurablePreparation(
          f.proof,
          'EMAIL_LOGIN',
          f.requestId,
        );
      }

      it('rejects legacy abandonment of a durable operation', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();

        const before = await f.request();

        const stored = await prisma.authOperation.findUniqueOrThrow({
          where: { id: operation.id },
        });

        await expect(
          operations.abandonPreparation(f.proof, operation.id),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        ).toEqual(stored);

        await expect(cancelDurable(f)).resolves.toEqual({
          requestId: f.requestId,
          cancelled: true,
        });
      });

      it('preserves the existing unfenced abandonment path', async () => {
        const f = await durableFixture();

        const operation = await operations.prepare(f.proof, 'EMAIL_LOGIN');

        await expect(
          operations.abandonPreparation(f.proof, operation.id),
        ).resolves.toEqual({
          operationId: operation.id,
          cancelled: true,
        });

        expect(
          await prisma.authPreparationRequest.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(0);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        ).toMatchObject({
          status: 'CANCELLED',
        });
      });

      it('creates a durable fence before preparation arrives', async () => {
        const f = await durableFixture();

        expect(await cancelDurable(f)).toEqual({
          requestId: f.requestId,
          cancelled: true,
        });

        const row = await f.request();

        expect(row).toMatchObject({
          status: 'CANCELLED',
          operationId: null,
          contextRevision: 1n,
          kind: 'EMAIL_LOGIN',
        });

        expect(row.cancelledAt).toEqual(row.createdAt);

        await expect(f.prepare()).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(row);

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(0);
      });

      it('atomically cancels a prepared request and its operation', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();

        const contextBefore = await prisma.authBrowserContext.findUniqueOrThrow(
          {
            where: { id: f.prepared.id },
          },
        );

        await cancelDurable(f);

        const row = await f.request();

        expect(row).toMatchObject({
          status: 'CANCELLED',
          operationId: operation.id,
        });

        expect(row.cancelledAt).toBeInstanceOf(Date);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        ).toMatchObject({
          status: 'CANCELLED',
          credentialConfirmedAt: null,
          userId: null,
          sessionId: null,
        });

        expect(
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: f.prepared.id },
          }),
        ).toEqual(contextBefore);

        await expect(f.prepare()).rejects.toBeInstanceOf(HttpException);

        await expect(
          operations.confirmCredential(
            f.proof,
            operation.recoveryCookieSlot,
            operation.recoveryCredential,
            'EMAIL_LOGIN',
          ),
        ).rejects.toBeInstanceOf(HttpException);
      });

      it.each([false, true])(
        'repeats cancellation without changing evidence: prepared=%s',
        async (prepared) => {
          const f = await durableFixture();

          if (prepared) await f.prepare();

          await cancelDurable(f);

          const before = await f.request();

          expect(await cancelDurable(f)).toEqual({
            requestId: f.requestId,
            cancelled: true,
          });

          expect(await f.request()).toEqual(before);
        },
      );

      it('preserves confirmed operations', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();

        await operations.confirmCredential(
          f.proof,
          operation.recoveryCookieSlot,
          operation.recoveryCredential,
          'EMAIL_LOGIN',
        );

        const before = await f.request();

        const operationBefore = await prisma.authOperation.findUniqueOrThrow({
          where: { id: operation.id },
        });

        await expect(cancelDurable(f)).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        ).toEqual(operationBefore);
      });

      it('serializes preparation against cancellation', async () => {
        const f = await durableFixture();

        const results = await Promise.allSettled([
          f.prepare(),
          cancelDurable(f),
        ]);

        expect(results[1].status).toBe('fulfilled');

        const row = await f.request();

        expect(row.status).toBe('CANCELLED');

        if (results[0].status === 'fulfilled') {
          expect(row.operationId).toBe(results[0].value.id);

          expect(
            await prisma.authOperation.findUniqueOrThrow({
              where: { id: results[0].value.id },
            }),
          ).toMatchObject({
            status: 'CANCELLED',
            credentialConfirmedAt: null,
          });
        } else {
          expect(row.operationId).toBeNull();
        }

        await expect(f.prepare()).rejects.toBeInstanceOf(HttpException);
      });

      it('serializes confirmation against durable cancellation', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();

        const results = await Promise.allSettled([
          operations.confirmCredential(
            f.proof,
            operation.recoveryCookieSlot,
            operation.recoveryCredential,
            'EMAIL_LOGIN',
          ),
          cancelDurable(f),
        ]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

        const row = await f.request();

        const stored = await prisma.authOperation.findUniqueOrThrow({
          where: { id: operation.id },
        });

        if (results[0].status === 'fulfilled') {
          expect(row.status).toBe('PREPARED');
          expect(stored.status).toBe('PREPARED');
          expect(stored.credentialConfirmedAt).toBeInstanceOf(Date);
        } else {
          expect(row.status).toBe('CANCELLED');
          expect(stored.status).toBe('CANCELLED');
          expect(stored.credentialConfirmedAt).toBeNull();
        }
      });

      it('serializes duplicate cancellation requests', async () => {
        const f = await durableFixture();

        const results = await Promise.all([cancelDurable(f), cancelDurable(f)]);

        expect(results[0]).toEqual(results[1]);

        expect(
          await prisma.authPreparationRequest.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(1);
      });

      it('rejects a mismatched operation kind', async () => {
        const f = await durableFixture();
        await f.prepare();

        const before = await f.request();

        await expect(
          operations.cancelDurablePreparation(
            f.proof,
            'GOOGLE_LOGIN',
            f.requestId,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);
      });

      it('rejects stale context revisions', async () => {
        const f = await durableFixture();
        await f.prepare();

        const before = await f.request();

        await expect(
          operations.cancelDurablePreparation(
            { ...f.proof, expectedRevision: 0n },
            'EMAIL_LOGIN',
            f.requestId,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);
      });

      it('rejects an unrelated context credential', async () => {
        const f = await durableFixture();
        const other = await durableFixture();

        await f.prepare();

        const before = await f.request();

        await expect(
          operations.cancelDurablePreparation(
            {
              ...f.proof,
              credential: other.prepared.credential,
            },
            'EMAIL_LOGIN',
            f.requestId,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);
      });

      it('does not cancel an operation belonging to another request', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();

        const before = await f.request();

        await operations.cancelDurablePreparation(
          f.proof,
          'EMAIL_LOGIN',
          randomUUID(),
        );

        expect(await f.request()).toEqual(before);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        ).toMatchObject({
          status: 'PREPARED',
          credentialConfirmedAt: null,
        });
      });

      it('persists the exact request and operation binding', async () => {
        const f = await durableFixture();
        const operation = await f.prepare();
        const row = await f.request();

        expect(row).toMatchObject({
          contextId: f.prepared.id,
          requestId: f.requestId,
          contextRevision: 1n,
          kind: 'EMAIL_LOGIN',
          status: 'PREPARED',
          operationId: operation.id,
          cancelledAt: null,
        });

        const stored = await prisma.authOperation.findUniqueOrThrow({
          where: { id: operation.id },
        });

        expect(row.createdAt).toEqual(stored.createdAt);
        expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(
          86_400_000,
        );
      });

      it('rejects duplicate preparation without changing evidence', async () => {
        const f = await durableFixture();
        await f.prepare();

        const before = await f.request();

        await expect(f.prepare()).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(1);
      });

      it('serializes concurrent identical requests', async () => {
        const f = await durableFixture();

        const results = await Promise.allSettled([f.prepare(), f.prepare()]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

        const row = await f.request();

        expect(row.status).toBe('PREPARED');
        expect(row.operationId).not.toBeNull();

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(1);
      });

      it('serializes different request identifiers', async () => {
        const f = await durableFixture();

        const results = await Promise.allSettled([
          f.prepare(),
          operations.prepareDurable(f.proof, 'EMAIL_LOGIN', randomUUID()),
        ]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

        expect(
          await prisma.authPreparationRequest.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(1);

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(1);
      });

      it('rejects a previously cancelled request identifier', async () => {
        const f = await durableFixture();

        const createdAt = new Date();

        await prisma.authPreparationRequest.create({
          data: {
            contextId: f.prepared.id,
            requestId: f.requestId,
            contextRevision: 1n,
            kind: 'EMAIL_LOGIN',
            status: 'CANCELLED',
            operationId: null,
            createdAt,
            cancelledAt: createdAt,
          },
        });

        const before = await f.request();

        await expect(f.prepare()).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(0);
      });

      it('prepares and cancels a durable logout operation', async () => {
        const f = await durableFixture();

        const prepared = await operations.prepareDurable(
          f.proof,
          'SESSION_LOGOUT',
          f.requestId,
        );

        expect(prepared.kind).toBe('SESSION_LOGOUT');

        expect(
          await operations.durablePreparationStatus(
            f.proof,
            'SESSION_LOGOUT',
            f.requestId,
          ),
        ).toMatchObject({
          requestId: f.requestId,
          outcome: 'ABANDONABLE',
          operationId: prepared.id,
        });

        expect(
          await operations.cancelDurablePreparation(
            f.proof,
            'SESSION_LOGOUT',
            f.requestId,
          ),
        ).toEqual({
          requestId: f.requestId,
          cancelled: true,
        });

        expect(
          await operations.durablePreparationStatus(
            f.proof,
            'SESSION_LOGOUT',
            f.requestId,
          ),
        ).toEqual({
          requestId: f.requestId,
          outcome: 'CANCELLED',
        });

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: prepared.id },
          }),
        ).toMatchObject({
          kind: 'SESSION_LOGOUT',
          status: 'CANCELLED',
          userId: null,
          sessionId: null,
          committedAt: null,
        });

        await expect(
          operations.prepareDurable(f.proof, 'SESSION_LOGOUT', f.requestId),
        ).rejects.toBeInstanceOf(HttpException);
      });

      it('fences a delayed durable logout preparation', async () => {
        const f = await durableFixture();

        await operations.cancelDurablePreparation(
          f.proof,
          'SESSION_LOGOUT',
          f.requestId,
        );

        await expect(
          operations.prepareDurable(f.proof, 'SESSION_LOGOUT', f.requestId),
        ).rejects.toBeInstanceOf(HttpException);

        expect(
          await prisma.authOperation.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(0);
      });

      it('rejects substitution of a durable logout request kind', async () => {
        const f = await durableFixture();

        await operations.prepareDurable(f.proof, 'SESSION_LOGOUT', f.requestId);

        const before = await f.request();

        await expect(
          operations.cancelDurablePreparation(
            f.proof,
            'EMAIL_LOGIN',
            f.requestId,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.request()).toEqual(before);
      });

      it('rejects a stale revision without registering a request', async () => {
        const f = await durableFixture();

        await expect(
          operations.prepareDurable(
            { ...f.proof, expectedRevision: 0n },
            'EMAIL_LOGIN',
            f.requestId,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(
          await prisma.authPreparationRequest.count({
            where: { contextId: f.prepared.id },
          }),
        ).toBe(0);
      });
    });

    async function abandonmentFixture() {
      const prepared = await contexts.prepare();
      contextIds.push(prepared.id);

      const confirmed = await contexts.confirm(
        prepared.cookieSlot,
        prepared.credential,
      );

      const proof = {
        cookieSlot: prepared.cookieSlot,
        credential: prepared.credential,
        expectedRevision: confirmed.revision,
      };

      const operation = await operations.prepare(proof, 'EMAIL_LOGIN');

      const snapshot = () =>
        prisma.authOperation.findUniqueOrThrow({
          where: { id: operation.id },
        });

      const confirm = () =>
        operations.confirmCredential(
          proof,
          operation.recoveryCookieSlot,
          operation.recoveryCredential,
          'EMAIL_LOGIN',
        );

      const abandon = () => operations.abandonPreparation(proof, operation.id);

      return {
        prepared,
        proof,
        operation,
        snapshot,
        confirm,
        abandon,
      };
    }

    describe('Unconfirmed preparation abandonment', () => {
      it('discovers preparation without mutating it', async () => {
        const f = await abandonmentFixture();
        const before = await f.snapshot();

        expect(await operations.findAbandonablePreparation(f.proof)).toEqual({
          operationId: f.operation.id,
          kind: 'EMAIL_LOGIN',
          expiresAt: f.operation.expiresAt,
        });

        expect(await f.snapshot()).toEqual(before);
      });

      it('durably cancels only the selected preparation', async () => {
        const f = await abandonmentFixture();

        const contextBefore = await prisma.authBrowserContext.findUniqueOrThrow(
          {
            where: { id: f.prepared.id },
          },
        );

        expect(await f.abandon()).toEqual({
          operationId: f.operation.id,
          cancelled: true,
        });

        const row = await f.snapshot();

        expect(row.status).toBe('CANCELLED');
        expect(row.resolvedAt).toBeInstanceOf(Date);
        expect(row.credentialConfirmedAt).toBeNull();
        expect(row.userId).toBeNull();
        expect(row.sessionId).toBeNull();

        expect(
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: f.prepared.id },
          }),
        ).toEqual(contextBefore);

        expect(await operations.findAbandonablePreparation(f.proof)).toBeNull();

        await expect(f.confirm()).rejects.toBeInstanceOf(HttpException);

        const replacement = await operations.prepare(f.proof, 'EMAIL_LOGIN');

        expect(replacement.id).not.toBe(f.operation.id);

        await expect(f.abandon()).rejects.toBeInstanceOf(HttpException);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: replacement.id },
          }),
        ).toMatchObject({
          status: 'PREPARED',
          credentialConfirmedAt: null,
        });
      });

      it('preserves a confirmed preparation', async () => {
        const f = await abandonmentFixture();
        await f.confirm();
        const before = await f.snapshot();

        await expect(
          operations.findAbandonablePreparation(f.proof),
        ).rejects.toBeInstanceOf(HttpException);

        await expect(f.abandon()).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      });

      it('rejects a substituted operation identifier', async () => {
        const f = await abandonmentFixture();
        const other = await abandonmentFixture();

        const before = await f.snapshot();
        const otherBefore = await other.snapshot();

        await expect(
          operations.abandonPreparation(f.proof, other.operation.id),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
        expect(await other.snapshot()).toEqual(otherBefore);
      });

      it('rejects a stale context revision', async () => {
        const f = await abandonmentFixture();
        const before = await f.snapshot();

        await expect(
          operations.abandonPreparation(
            { ...f.proof, expectedRevision: 0n },
            f.operation.id,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      });

      it('rejects an unrelated context credential', async () => {
        const f = await abandonmentFixture();
        const other = await abandonmentFixture();
        const before = await f.snapshot();

        await expect(
          operations.abandonPreparation(
            {
              ...f.proof,
              credential: other.prepared.credential,
            },
            f.operation.id,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      });

      it('serializes confirmation against abandonment', async () => {
        const f = await abandonmentFixture();

        const results = await Promise.allSettled([f.confirm(), f.abandon()]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

        const row = await f.snapshot();

        if (results[0].status === 'fulfilled') {
          expect(row.status).toBe('PREPARED');
          expect(row.credentialConfirmedAt).toBeInstanceOf(Date);
          expect(row.resolvedAt).toBeNull();
        } else {
          expect(row.status).toBe('CANCELLED');
          expect(row.credentialConfirmedAt).toBeNull();
          expect(row.resolvedAt).toBeInstanceOf(Date);
        }
      });
    });

    async function fixture(
      kind: 'EMAIL_LOGIN' | 'GOOGLE_LOGIN' = 'EMAIL_LOGIN',
      consumeChallenge = true,
      googleSubject = '18' + randomUUID().replace(/-/g, ''),
    ) {
      const userId = randomUUID();

      const username = 'cp18_' + userId.replace(/-/g, '').slice(0, 12);

      userIds.push(userId);

      await prisma.user.create({
        data: {
          id: userId,
          fullName: 'Checkpoint 18 Test Fixture',
          username,
          usernameNormalized: username,
          email: username + '@example.invalid',
          passwordHash: PASSWORD_HASH,
          emailVerifiedAt: new Date(),
        },
      });

      const prepared = await contexts.prepare();

      contextIds.push(prepared.id);

      const confirmed = await contexts.confirm(
        prepared.cookieSlot,
        prepared.credential,
      );

      expect(confirmed.id).toBe(prepared.id);
      expect(confirmed.revision).toBe(1n);

      const contextProof = {
        cookieSlot: prepared.cookieSlot,
        credential: prepared.credential,
        expectedRevision: confirmed.revision,
      };

      const secrets = new GoogleChallengeSecretService();

      const database = prisma as unknown as PrismaService;

      const issued =
        kind === 'GOOGLE_LOGIN'
          ? await (async () => {
              const issueOperation = await operations.prepare(
                contextProof,
                'GOOGLE_CHALLENGE',
              );

              await operations.confirmCredential(
                contextProof,
                issueOperation.recoveryCookieSlot,
                issueOperation.recoveryCredential,
                'GOOGLE_CHALLENGE',
              );

              const issueProof = {
                context: contextProof,
                recoveryCookieSlot: issueOperation.recoveryCookieSlot,
                recoveryCredential: issueOperation.recoveryCredential,
                expectedKind: 'GOOGLE_CHALLENGE',
              };

              const result = await new GoogleChallengeIssuanceService(
                database,
                secrets,
              ).issueCoordinated(issueProof);

              await new GoogleChallengeAcknowledgementService(
                database,
                secrets,
              ).acknowledge(
                issueProof,
                result.cookieSlot,
                result.browserBinding,
              );

              return result;
            })()
          : null;

      const operation = await operations.prepare(contextProof, kind);

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        kind,
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: kind,
      };

      if (issued && consumeChallenge) {
        const result = await new CoordinatedGoogleChallengeConsumptionService(
          database,
          secrets,
        ).consume(
          issued.nonce,
          issued.browserBinding,
          issued.cookieSlot,
          proof,
          await verifySyntheticGoogleIdentity(issued.nonce, googleSubject),
        );

        expect(result).toEqual({
          consumed: true,
          operationId: operation.id,
        });
      }

      const throttleKey = 'account:' + userId;

      throttleKeys.push(throttleKey);

      await prisma.authLoginThrottle.create({
        data: {
          key: throttleKey,
          sequence: 0n,
        },
      });

      const rows = await prisma.$queryRaw<
        Array<{ now: Date }>
      >`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`;

      const createdAt = rows[0]!.now;

      const reservation = await prisma.authLoginAttempt.create({
        data: {
          throttleKey,
          status: 'RESERVED',
          createdAt,
          expiresAt: new Date(createdAt.getTime() + 60_000),
        },
      });

      return {
        userId,
        contextId: prepared.id,
        operationId: operation.id,
        reservationId: reservation.id,
        originalContextExpiry: prepared.expiresAt,
        originalOperationExpiry: operation.expiresAt,
        proof,
      };
    }

    type Fixture = Awaited<ReturnType<typeof fixture>>;

    async function execute(
      f: Fixture,
      passwordHash = PASSWORD_HASH,
      reservationId = f.reservationId,
    ) {
      return sessions.createCoordinatedPasswordSession(
        f.userId,
        passwordHash,
        reservationId,
        f.proof,
      );
    }

    describe('Exact authority release PostgreSQL reconciliation', () => {
      async function reconciliationFixture() {
        const f = await fixture();
        const initial = await execute(f);

        await acknowledgementService().acknowledge(
          {
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: initial.contextRevision,
            },
          },
          initial.refreshToken,
          initial.refreshCookieSlot,
        );

        const identity = {
          userId: f.userId,
          sessionId: initial.sessionId,
        };

        const proof = {
          ...f.proof.context,
          expectedRevision: initial.contextRevision,
        };

        const service = new CoordinatedRevocationService(
          prisma as unknown as PrismaService,
        );

        async function snapshot() {
          return {
            session: await prisma.authSession.findUniqueOrThrow({
              where: { id: identity.sessionId },
            }),
            context: await prisma.authBrowserContext.findUniqueOrThrow({
              where: { id: f.contextId },
            }),
            operation: await prisma.authOperation.findUniqueOrThrow({
              where: { id: f.operationId },
            }),
            history: await prisma.authRefreshTokenHistory.findMany({
              where: { sessionId: identity.sessionId },
              orderBy: { id: 'asc' },
            }),
          };
        }

        async function revoke() {
          const token = new OneTimeTokenService().generate('PASSWORD_RESET');

          await prisma.authToken.create({
            data: {
              userId: f.userId,
              purpose: 'PASSWORD_RESET',
              tokenHash: token.tokenHash,
              createdAt: new Date(Date.now() - 1000),
              expiresAt: new Date(Date.now() + 600000),
            },
          });

          await prisma.$transaction(async (tx) => {
            await configureSessionTransaction(tx);
            expect(await lockSessionUser(tx, f.userId)).toBe(true);

            await expect(
              resetPasswordLocked(
                tx,
                f.userId,
                token.tokenHash,
                DIFFERENT_PASSWORD_HASH,
              ),
            ).resolves.toEqual({ kind: 'RESET' });
          }, SESSION_TRANSACTION_OPTIONS);
        }

        function reconcile(suppliedIdentity = identity, suppliedProof = proof) {
          return service.execute(suppliedIdentity, suppliedProof, {
            kind: 'VERIFIED_RECONCILIATION',
          });
        }

        return {
          f,
          identity,
          proof,
          snapshot,
          revoke,
          reconcile,
        };
      }

      it('releases only the exact revoked authoritative session', async () => {
        const f = await reconciliationFixture();
        const other = await reconciliationFixture();

        await f.revoke();

        const before = await f.snapshot();
        const unrelated = await other.snapshot();

        expect(before.session.revokedAt).toBeInstanceOf(Date);
        expect(before.session.isContextAuthoritative).toBe(true);
        expect(before.session.authorityReleasedAtRevision).toBeNull();

        const next = f.proof.expectedRevision + 1n;

        await expect(f.reconcile()).resolves.toEqual({
          contextRevision: next,
        });

        const after = await f.snapshot();

        expect(after.context.revision).toBe(next);
        expect(after.context.expiresAt).toEqual(before.context.expiresAt);

        expect(after.session).toEqual({
          ...before.session,
          isContextAuthoritative: false,
          authorityReleasedAtRevision: next,
          updatedAt: after.session.updatedAt,
        });

        expect(after.operation).toEqual(before.operation);
        expect(after.history).toEqual(before.history);
        expect(await other.snapshot()).toEqual(unrelated);
      }, 20_000);

      it('retries a confirmed exact release without further mutation', async () => {
        const f = await reconciliationFixture();
        await f.revoke();

        const result = await f.reconcile();
        const committed = await f.snapshot();

        await expect(f.reconcile()).resolves.toEqual(result);

        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);

      it('preserves an active authoritative session', async () => {
        const f = await reconciliationFixture();
        const before = await f.snapshot();

        await expect(f.reconcile()).rejects.toMatchObject({
          status: 409,
        });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects unrelated identity without changing either context', async () => {
        const f = await reconciliationFixture();
        const other = await reconciliationFixture();

        await f.revoke();

        const before = await f.snapshot();
        const unrelated = await other.snapshot();

        await expect(f.reconcile(other.identity)).rejects.toBeInstanceOf(
          HttpException,
        );

        expect(await f.snapshot()).toEqual(before);
        expect(await other.snapshot()).toEqual(unrelated);
      }, 20_000);

      it('serializes concurrent exact-session reconciliation', async () => {
        const f = await reconciliationFixture();
        await f.revoke();

        const next = f.proof.expectedRevision + 1n;

        const results = await Promise.all([f.reconcile(), f.reconcile()]);

        expect(results).toEqual([
          { contextRevision: next },
          { contextRevision: next },
        ]);

        const after = await f.snapshot();

        expect(after.context.revision).toBe(next);
        expect(after.session.authorityReleasedAtRevision).toBe(next);
        expect(after.session.isContextAuthoritative).toBe(false);
      }, 20_000);

      it('rejects a retry without durable release evidence', async () => {
        const f = await reconciliationFixture();
        await f.revoke();
        await f.reconcile();

        await prisma.authSession.update({
          where: { id: f.identity.sessionId },
          data: { authorityReleasedAtRevision: null },
        });

        const before = await f.snapshot();

        await expect(f.reconcile()).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects a retry with an incorrect release revision', async () => {
        const f = await reconciliationFixture();
        await f.revoke();
        await f.reconcile();

        await prisma.authSession.update({
          where: { id: f.identity.sessionId },
          data: {
            authorityReleasedAtRevision: f.proof.expectedRevision,
          },
        });

        const before = await f.snapshot();

        await expect(f.reconcile()).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects invalid release evidence on an active session', async () => {
        const f = await reconciliationFixture();
        const before = await f.snapshot();

        await expect(
          prisma.authSession.update({
            where: { id: f.identity.sessionId },
            data: {
              authorityReleasedAtRevision: f.proof.expectedRevision + 1n,
            },
          }),
        ).rejects.toThrow();

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rolls back authority release when context persistence fails', async () => {
        const f = await reconciliationFixture();
        await f.revoke();

        const before = await f.snapshot();

        // Install a temporary failure injector in the isolated
        // test database. The trigger rejects only the intended
        // context revision update.

        const contextId = f.f.contextId;

        expect(contextId).toMatch(/^[0-9a-f-]{36}$/);

        await prisma.$executeRawUnsafe(`
          CREATE FUNCTION public.cp18_reconciliation_failure()
          RETURNS trigger
          LANGUAGE plpgsql
          AS $failure$
          BEGIN
            IF OLD.id = '${contextId}'::uuid
              AND NEW.revision <> OLD.revision
            THEN
              RAISE EXCEPTION 'Injected reconciliation persistence failure';
            END IF;
            RETURN NEW;
          END;
          $failure$
        `);

        try {
          await prisma.$executeRawUnsafe(`
            CREATE TRIGGER cp18_reconciliation_failure
            BEFORE UPDATE ON public."AuthBrowserContext"
            FOR EACH ROW
            EXECUTE FUNCTION public.cp18_reconciliation_failure()
          `);

          try {
            await expect(f.reconcile()).rejects.toMatchObject({
              status: 503,
            });

            expect(await f.snapshot()).toEqual(before);
          } finally {
            await prisma.$executeRawUnsafe(`
              DROP TRIGGER cp18_reconciliation_failure
              ON public."AuthBrowserContext"
            `);
          }
        } finally {
          await prisma.$executeRawUnsafe(`
            DROP FUNCTION public.cp18_reconciliation_failure()
          `);
        }

        await expect(f.reconcile()).resolves.toEqual({
          contextRevision: f.proof.expectedRevision + 1n,
        });
      }, 20_000);

      it('preserves newer authority in the same context against an older retry', async () => {
        const f = await reconciliationFixture();

        await f.revoke();
        await f.reconcile();

        const released = await f.snapshot();

        // Construct a newer authoritative session using the
        // existing verified session fixture as a template.
        // This isolates the stale-reconciliation protection
        // from the separate session issuance workflow.

        const newer = await reconciliationFixture();
        const template = await newer.snapshot();

        await prisma.$transaction(async (tx) => {
          await tx.authSession.update({
            where: { id: template.session.id },
            data: {
              browserContextId: f.f.contextId,
            },
          });

          await tx.authBrowserContext.update({
            where: { id: f.f.contextId },
            data: {
              revision: released.context.revision + 1n,
            },
          });
        });

        const before = await f.snapshot();

        const newerBefore = await prisma.authSession.findUniqueOrThrow({
          where: { id: template.session.id },
        });

        expect(newerBefore.browserContextId).toBe(f.f.contextId);
        expect(newerBefore.isContextAuthoritative).toBe(true);
        expect(newerBefore.revokedAt).toBeNull();

        await expect(f.reconcile()).rejects.toMatchObject({
          status: 409,
        });

        expect(await f.snapshot()).toEqual(before);

        expect(
          await prisma.authSession.findUniqueOrThrow({
            where: { id: template.session.id },
          }),
        ).toEqual(newerBefore);
      }, 20_000);

      it('rejects a nonpositive release revision', async () => {
        const f = await reconciliationFixture();
        await f.revoke();
        await f.reconcile();

        const before = await f.snapshot();

        await expect(
          prisma.authSession.update({
            where: { id: f.identity.sessionId },
            data: { authorityReleasedAtRevision: 0n },
          }),
        ).rejects.toThrow();

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);
    });



    describe('Expired revoked logout PostgreSQL resolution', () => {
      async function resolutionFixture(
        options: {
          expired?: boolean;
          revoked?: boolean;
        } = {},
      ) {
        const expired = options.expired ?? true;
        const revoked = options.revoked ?? true;

        const f = await logoutSecurityFixture();
        const initial = await f.snapshot();
        const contextId = initial.context.id;
        const sessionId = initial.session.id;
        const userId = initial.session.userId;

        expect(initial.operation.status).toBe('PREPARED');
        expect(initial.operation.credentialConfirmedAt)
          .toBeInstanceOf(Date);
        expect(initial.session.isContextAuthoritative).toBe(true);

        if (expired) {
          // Move only this synthetic fixture's timeline.
          // Preserve original lifetime durations and ordering.

          await prisma.$transaction(async tx => {
            const contextsChanged = await tx.$executeRaw`
              UPDATE "AuthBrowserContext"
              SET
                "createdAt" = "createdAt" - INTERVAL '25 hours',
                "updatedAt" = "updatedAt" - INTERVAL '25 hours',
                "expiresAt" = "expiresAt" - INTERVAL '25 hours'
              WHERE id = ${contextId}::uuid
            `;

            expect(contextsChanged).toBe(1);

            const sessionsChanged = await tx.$executeRaw`
              UPDATE "AuthSession"
              SET
                "createdAt" = "createdAt" - INTERVAL '25 hours',
                "updatedAt" = "updatedAt" - INTERVAL '25 hours',
                "lastUsedAt" = "lastUsedAt" - INTERVAL '25 hours',
                "expiresAt" = "expiresAt" - INTERVAL '25 hours'
              WHERE id = ${sessionId}::uuid
                AND "userId" = ${userId}::uuid
                AND "browserContextId" = ${contextId}::uuid
            `;

            expect(sessionsChanged).toBe(1);

            const operationsChanged = await tx.$executeRaw`
              UPDATE "AuthOperation"
              SET
                "createdAt" = "createdAt" - INTERVAL '25 hours',
                "updatedAt" = "updatedAt" - INTERVAL '25 hours',
                "expiresAt" = "expiresAt" - INTERVAL '25 hours',
                "credentialConfirmedAt" =
                  "credentialConfirmedAt" - INTERVAL '25 hours',
                "processingDeadlineAt" =
                  "processingDeadlineAt" - INTERVAL '25 hours',
                "accountCommittedAt" =
                  "accountCommittedAt" - INTERVAL '25 hours',
                "committedAt" =
                  "committedAt" - INTERVAL '25 hours',
                "acknowledgedAt" =
                  "acknowledgedAt" - INTERVAL '25 hours',
                "resolvedAt" =
                  "resolvedAt" - INTERVAL '25 hours'
              WHERE "contextId" = ${contextId}::uuid
            `;

            expect(operationsChanged).toBeGreaterThanOrEqual(2);

            const preparationsChanged = await tx.$executeRaw`
              UPDATE "AuthPreparationRequest"
              SET
                "createdAt" = "createdAt" - INTERVAL '25 hours',
                "cancelledAt" =
                  "cancelledAt" - INTERVAL '25 hours'
              WHERE "contextId" = ${contextId}::uuid
            `;

            expect(preparationsChanged).toBeGreaterThanOrEqual(1);
          });
        }

        if (revoked) {
          const changed = await prisma.$executeRaw`
            UPDATE "AuthSession"
            SET
              "revokedAt" =
                date_trunc(
                  'milliseconds',
                  clock_timestamp() AT TIME ZONE 'UTC'
                )
            WHERE id = ${sessionId}::uuid
              AND "userId" = ${userId}::uuid
              AND "browserContextId" = ${contextId}::uuid
              AND "revokedAt" IS NULL
          `;

          expect(changed).toBe(1);
        }

        async function snapshot() {
          return {
            state: await f.snapshot(),
            operations: await prisma.authOperation.findMany({
              where: { contextId },
              orderBy: { id: 'asc' },
            }),
            preparations:
              await prisma.authPreparationRequest.findMany({
                where: { contextId },
                orderBy: { requestId: 'asc' },
              }),
            sessions: await prisma.authSession.findMany({
              where: { browserContextId: contextId },
              orderBy: { id: 'asc' },
            }),
            history:
              await prisma.authRefreshTokenHistory.findMany({
                where: { session: { userId } },
                orderBy: { id: 'asc' },
              }),
          };
        }

        const before = await snapshot();

        const [{ now }] = await prisma.$queryRaw<
          Array<{ now: Date }>
        >`
          SELECT
            (clock_timestamp() AT TIME ZONE 'UTC') AS now
        `;

        const original = before.state;

        expect(original.operation.expiresAt <= now)
          .toBe(expired);

        expect(original.context.expiresAt.getTime())
          .toBeGreaterThan(now.getTime());

        expect(original.session.expiresAt.getTime())
          .toBeGreaterThan(now.getTime());

        expect(original.operation.expiresAt.getTime() -
          original.operation.createdAt.getTime())
          .toBe(initial.operation.expiresAt.getTime() -
            initial.operation.createdAt.getTime());

        expect(original.session.expiresAt.getTime() -
          original.session.createdAt.getTime())
          .toBe(initial.session.expiresAt.getTime() -
            initial.session.createdAt.getTime());

        expect(original.context.expiresAt.getTime() -
          original.context.createdAt.getTime())
          .toBe(initial.context.expiresAt.getTime() -
            initial.context.createdAt.getTime());

        expect(original.operation.status).toBe('PREPARED');
        expect(original.operation.userId).toBeNull();
        expect(original.operation.sessionId).toBeNull();
        expect(original.operation.committedAt).toBeNull();

        expect(original.session.isContextAuthoritative).toBe(true);
        expect(original.session.authorityReleasedAtRevision)
          .toBeNull();

        expect(original.session.revokedAt !== null)
          .toBe(revoked);

        const proof = f.proof.context;

        const expected = {
          operationId: original.operation.id,
          contextRevision: original.context.revision + 1n,
          ownedRefreshCookieSlot:
            original.session.refreshCookieSlot!,
        };

        function resolve(
          overrides: {
            proof?: typeof proof;
            operationId?: string;
            operationSlot?: string;
            refreshHash?: string | null;
            refreshSlot?: string;
            service?: CoordinatedExpiredLogoutResolutionService;
          } = {},
        ) {
          const service = overrides.service ??
            new CoordinatedExpiredLogoutResolutionService(
              prisma as unknown as PrismaService,
            );

          return service.resolve(
            overrides.proof ?? proof,
            overrides.operationId ?? original.operation.id,
            overrides.operationSlot ??
              original.operation.recoveryCookieSlot,
            overrides.refreshHash === undefined
              ? original.session.refreshTokenHash
              : overrides.refreshHash,
            overrides.refreshSlot ??
              original.session.refreshCookieSlot!,
          );
        }

        async function assertUnchanged() {
          expect(await snapshot()).toEqual(before);
        }

        async function assertResolved() {
          const after = await snapshot();
          const revision = expected.contextRevision;

          const operation = after.state.operation;

          expect(operation.resolvedAt).toBeInstanceOf(Date);

          expect(operation.resolvedAt!.getTime())
            .toBeGreaterThanOrEqual(
              original.operation.expiresAt.getTime(),
            );

          expect(operation).toEqual({
            ...original.operation,
            status: 'RECOVERED',
            resolvedAt: operation.resolvedAt,
            updatedAt: operation.updatedAt,
            userId,
            sessionId,
          });

          expect(operation.committedAt).toBeNull();
          expect(operation.acknowledgedAt).toBeNull();
          expect(operation.processingDeadlineAt).toBeNull();

          expect(after.state.session).toEqual({
            ...original.session,
            isContextAuthoritative: false,
            authorityReleasedAtRevision: revision,
            updatedAt: after.state.session.updatedAt,
          });

          expect(after.state.context).toEqual({
            ...original.context,
            revision,
            updatedAt: after.state.context.updatedAt,
          });

          expect(after.operations).toEqual(
            before.operations.map(row =>
              row.id === operation.id ? operation : row,
            ),
          );

          expect(after.sessions).toEqual(
            before.sessions.map(row =>
              row.id === sessionId ? after.state.session : row,
            ),
          );

          expect(after.preparations)
            .toEqual(before.preparations);

          expect(after.history).toEqual(before.history);

          expect(after.sessions.filter(
            row => row.isContextAuthoritative,
          )).toHaveLength(0);

          return after;
        }

        return {
          f,
          proof,
          before,
          expected,
          resolve,
          snapshot,
          assertUnchanged,
          assertResolved,
        };
      }

      function differentHex(value: string): string {
        return value === '0'.repeat(64)
          ? '1'.repeat(64)
          : '0'.repeat(64);
      }

      it('resolves the exact expired revoked logout once', async () => {
        const r = await resolutionFixture();

        await expect(r.resolve())
          .resolves.toEqual(r.expected);

        await r.assertResolved();
      }, 20_000);

      it('returns the exact receipt with or without the removed refresh cookie', async () => {
        const r = await resolutionFixture();

        await r.resolve();

        const after = await r.assertResolved();

        await expect(r.resolve())
          .resolves.toEqual(r.expected);

        await expect(r.resolve({ refreshHash: null }))
          .resolves.toEqual(r.expected);

        await expect(r.resolve({
          refreshHash: differentHex(
            r.before.state.session.refreshTokenHash,
          ),
        })).rejects.toMatchObject({ status: 409 });

        await expect(r.resolve({
          refreshHash: null,
          refreshSlot: differentHex(
            r.expected.ownedRefreshCookieSlot,
          ),
        })).rejects.toMatchObject({ status: 409 });

        expect(await r.snapshot()).toEqual(after);
      }, 20_000);

      it('serializes concurrent resolution without duplicate mutation', async () => {
        const r = await resolutionFixture();

        const results = await Promise.all([
          r.resolve(),
          r.resolve(),
        ]);

        expect(results).toEqual([
          r.expected,
          r.expected,
        ]);

        await r.assertResolved();
      }, 20_000);

      it('rejects a missing refresh credential before initial resolution', async () => {
        const r = await resolutionFixture();

        await expect(r.resolve({ refreshHash: null }))
          .rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects an incorrect retained refresh hash', async () => {
        const r = await resolutionFixture();

        await expect(r.resolve({
          refreshHash: differentHex(
            r.before.state.session.refreshTokenHash,
          ),
        })).rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects an incorrect retained refresh slot', async () => {
        const r = await resolutionFixture();

        await expect(r.resolve({
          refreshSlot: differentHex(
            r.expected.ownedRefreshCookieSlot,
          ),
        })).rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects an incorrect expired operation slot', async () => {
        const r = await resolutionFixture();

        await expect(r.resolve({
          operationSlot: differentHex(
            r.before.state.operation.recoveryCookieSlot,
          ),
        })).rejects.toMatchObject({ status: 409 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects a substituted context credential', async () => {
        const r = await resolutionFixture();
        const other = await resolutionFixture();

        await expect(r.resolve({
          proof: {
            ...r.proof,
            credential: other.proof.credential,
          },
        })).rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
        await other.assertUnchanged();
      }, 20_000);

      it('does not revoke an active session through expired recovery', async () => {
        const r = await resolutionFixture({
          revoked: false,
        });

        await expect(r.resolve())
          .rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects an unexpired logout operation', async () => {
        const r = await resolutionFixture({
          expired: false,
        });

        await expect(r.resolve())
          .rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      }, 20_000);

      it('rejects substitution of an unrelated operation', async () => {
        const r = await resolutionFixture();
        const other = await resolutionFixture();

        await expect(r.resolve({
          operationId: other.expected.operationId,
          operationSlot:
            other.before.state.operation.recoveryCookieSlot,
        })).rejects.toMatchObject({ status: 409 });

        await r.assertUnchanged();
        await other.assertUnchanged();
      }, 20_000);

      it('preserves an independently authenticated session', async () => {
        const r = await resolutionFixture();

        const other = await resolutionFixture({
          revoked: false,
          expired: false,
        });

        await r.resolve();
        await r.assertResolved();
        await other.assertUnchanged();
      }, 20_000);

      it('rejects receipt replay after a newer context revision', async () => {
        const r = await resolutionFixture();

        await r.resolve();
        await r.assertResolved();

        await prisma.authBrowserContext.update({
          where: { id: r.before.state.context.id },
          data: {
            revision: { increment: 1n },
          },
        });

        const newer = await r.snapshot();

        await expect(r.resolve({ refreshHash: null }))
          .rejects.toMatchObject({ status: 409 });

        expect(await r.snapshot()).toEqual(newer);
      }, 20_000);

      it('rolls back all mutations after final resolution SQL failure', async () => {
        const r = await resolutionFixture();

        let injected = false;

        const failingClient = {
          $transaction: async (
            callback: (tx: any) => Promise<unknown>,
            options: any,
          ) =>
            prisma.$transaction(async tx => {
              const wrapped = new Proxy(tx, {
                get(target, property) {
                  if (property === '$queryRaw') {
                    return async (
                      strings: TemplateStringsArray,
                      ...values: unknown[]
                    ) => {
                      const sql = strings.join('?');

                      const result = await target.$queryRaw(
                        strings,
                        ...values,
                      );

                      if (
                        sql.includes('UPDATE "AuthOperation"') &&
                        sql.includes("status = 'RECOVERED'")
                      ) {
                        expect(result).toEqual([
                          {
                            operationId: r.expected.operationId,
                            contextRevision:
                              r.expected.contextRevision,
                          },
                        ]);

                        injected = true;

                        throw new Error(
                          'Synthetic expired resolution rollback',
                        );
                      }

                      return result;
                    };
                  }

                  const value = Reflect.get(
                    target,
                    property,
                    target,
                  );

                  return typeof value === 'function'
                    ? value.bind(target)
                    : value;
                },
              });

              return callback(wrapped);
            }, options),
        };

        const service =
          new CoordinatedExpiredLogoutResolutionService(
            failingClient as unknown as PrismaService,
          );

        await expect(r.resolve({ service }))
          .rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await r.assertUnchanged();

        await expect(r.resolve())
          .resolves.toEqual(r.expected);

        await r.assertResolved();
      }, 20_000);
    });

    describe('Reloaded revoked logout PostgreSQL recovery', () => {
      async function revokedFixture() {
        const f = await logoutSecurityFixture();

        await prisma.authSession.update({
          where: { id: f.identity.sessionId },
          data: { revokedAt: new Date() },
        });

        const before = await f.snapshot();

        expect(before.session.revokedAt).toBeInstanceOf(Date);
        expect(before.session.isContextAuthoritative).toBe(true);
        expect(before.session.authorityReleasedAtRevision).toBeNull();

        expect(before.operation).toMatchObject({
          kind: 'SESSION_LOGOUT',
          status: 'PREPARED',
          userId: null,
          sessionId: null,
        });

        expect(before.operation.credentialConfirmedAt)
          .toBeInstanceOf(Date);

        return { f, before };
      }

      function recover(
        f: Awaited<ReturnType<typeof logoutSecurityFixture>>,
        overrides: {
          operationId?: string;
          refreshHash?: string;
          refreshCookieSlot?: string;
          service?: CoordinatedDurableLogoutService;
        } = {},
      ) {
        const authorization = f.restrictedAuthorization();

        const service = overrides.service ??
          new CoordinatedDurableLogoutService(
            prisma as unknown as PrismaService,
          );

        return service.recoverReloadedRevokedLogout(
          f.proof,
          overrides.operationId ?? f.original.operation.id,
          overrides.refreshHash ?? authorization.refreshHash,
          overrides.refreshCookieSlot ??
            authorization.refreshCookieSlot,
          new Date(Date.now() + 30_000),
        );
      }

      async function assertRecovered(
        f: Awaited<ReturnType<typeof logoutSecurityFixture>>,
        before: Awaited<ReturnType<typeof f.snapshot>>,
      ) {
        const after = await f.snapshot();
        const revision = before.context.revision + 1n;

        expect(after.context.revision).toBe(revision);

        expect(after.context.expiresAt)
          .toEqual(before.context.expiresAt);

        expect(after.session).toEqual({
          ...before.session,
          isContextAuthoritative: false,
          authorityReleasedAtRevision: revision,
          updatedAt: after.session.updatedAt,
        });

        // In particular, the original revocation timestamp,
        // refresh credential and absolute session expiry
        // must remain unchanged.
        expect(after.session.revokedAt)
          .toEqual(before.session.revokedAt);

        expect(after.session.refreshTokenHash)
          .toEqual(before.session.refreshTokenHash);

        expect(after.session.expiresAt)
          .toEqual(before.session.expiresAt);

        expect(after.operation).toMatchObject({
          kind: 'SESSION_LOGOUT',
          status: 'COMMITTED',
          userId: f.identity.userId,
          sessionId: f.identity.sessionId,
          expectedContextRevision: before.context.revision,
          refreshOutcome: null,
          acknowledgedAt: null,
        });

        expect(after.operation.committedAt)
          .toBeInstanceOf(Date);

        expect(await prisma.authSession.count({
          where: {
            browserContextId: before.context.id,
            isContextAuthoritative: true,
          },
        })).toBe(0);
      }

      it('recovers the exact already-revoked authoritative session', async () => {
        const { f, before } = await revokedFixture();

        const result = await recover(f);

        expect(result).toEqual({
          operationId: before.operation.id,
          contextRevision: before.context.revision + 1n,
          ownedRefreshCookieSlot: before.session.refreshCookieSlot,
        });

        await assertRecovered(f, before);
      }, 20_000);

      it('rejects cookie-only recovery of an active session', async () => {
        const f = await logoutSecurityFixture();

        const before = await f.snapshot();

        expect(before.session.revokedAt).toBeNull();

        await expect(recover(f))
          .rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects an incorrect retained refresh hash without mutations', async () => {
        const { f, before } = await revokedFixture();

        const authorization = f.restrictedAuthorization();

        const wrongHash =
          authorization.refreshHash === '0'.repeat(64)
            ? '1'.repeat(64)
            : '0'.repeat(64);

        await expect(recover(f, {
          refreshHash: wrongHash,
        })).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects an incorrect retained refresh cookie slot without mutations', async () => {
        const { f, before } = await revokedFixture();

        const authorization = f.restrictedAuthorization();

        const wrongSlot =
          authorization.refreshCookieSlot === '0'.repeat(64)
            ? '1'.repeat(64)
            : '0'.repeat(64);

        await expect(recover(f, {
          refreshCookieSlot: wrongSlot,
        })).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects substitution of a different logout operation', async () => {
        const { f, before } = await revokedFixture();
        const other = await logoutSecurityFixture();

        const unrelated = await other.snapshot();

        await expect(recover(f, {
          operationId: unrelated.operation.id,
        })).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
        expect(await other.snapshot()).toEqual(unrelated);
      }, 20_000);

      it('preserves an unrelated authenticated session during recovery', async () => {
        const { f, before } = await revokedFixture();
        const other = await logoutSecurityFixture();

        const unrelated = await other.snapshot();

        expect(unrelated.session.revokedAt).toBeNull();

        await recover(f);

        await assertRecovered(f, before);

        expect(await other.snapshot()).toEqual(unrelated);
      }, 20_000);

      it('rolls back revoked logout recovery after completion SQL failure', async () => {
        const { f, before } = await revokedFixture();

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            async $queryRaw({ args, query }) {
              const result = await query(args);

              if (
                Array.isArray(result) &&
                result.some(
                  (row) =>
                    row &&
                    typeof row === 'object' &&
                    'committedAt' in row &&
                    row.committedAt instanceof Date &&
                    'sessionId' in row &&
                    row.sessionId === f.identity.sessionId,
                )
              ) {
                injected = true;

                throw new Error(
                  'Synthetic reloaded logout completion failure',
                );
              }

              return result;
            },
          },
        });

        const failingService = new CoordinatedDurableLogoutService(
          failingClient as unknown as PrismaService,
        );

        await expect(recover(f, {
          service: failingService,
        })).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        expect(await f.snapshot()).toEqual(before);

        await recover(f);
        await assertRecovered(f, before);
      }, 20_000);
    });

    it('commits durable logout atomically', async () => {
      const f = await fixture();
      const initial = await execute(f);

      await acknowledgementService().acknowledge(
        {
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: initial.contextRevision,
          },
        },
        initial.refreshToken,
        initial.refreshCookieSlot,
      );

      const contextProof = {
        ...f.proof.context,
        expectedRevision: initial.contextRevision,
      };

      const operation = await operations.prepareDurable(
        contextProof,
        'SESSION_LOGOUT',
        randomUUID(),
      );

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        'SESSION_LOGOUT',
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: 'SESSION_LOGOUT' as const,
      };

      const service = new CoordinatedDurableLogoutService(
        prisma as unknown as PrismaService,
      );

      const before = await prisma.authSession.findUniqueOrThrow({
        where: { id: initial.sessionId },
      });

      expect(before.revokedAt).toBeNull();
      expect(before.isContextAuthoritative).toBe(true);

      const result = await service.execute(
        {
          userId: before.userId,
          sessionId: before.id,
        },
        proof,
        { kind: 'VERIFIED_ACCESS' },
        new Date(Date.now() + 30_000),
      );

      expect(result).toEqual({
        operationId: operation.id,
        contextRevision: initial.contextRevision + 1n,
        ownedRefreshCookieSlot: before.refreshCookieSlot,
      });

      const committed = await prisma.authOperation.findUniqueOrThrow({
        where: { id: operation.id },
      });

      const after = await prisma.authSession.findUniqueOrThrow({
        where: { id: before.id },
      });

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: before.browserContextId! },
      });

      expect(committed).toMatchObject({
        kind: 'SESSION_LOGOUT',
        status: 'COMMITTED',
        userId: before.userId,
        sessionId: before.id,
        contextId: before.browserContextId,
        expectedContextRevision: initial.contextRevision,
        refreshOutcome: null,
        acknowledgedAt: null,
      });

      expect(committed.committedAt).toBeInstanceOf(Date);
      expect(after.revokedAt).toBeInstanceOf(Date);
      expect(after.isContextAuthoritative).toBe(false);

      expect(before.authorityReleasedAtRevision).toBeNull();

      expect(after).toEqual({
        ...before,
        revokedAt: after.revokedAt,
        isContextAuthoritative: false,
        authorityReleasedAtRevision: initial.contextRevision + 1n,
        updatedAt: after.updatedAt,
      });

      expect(context.revision).toBe(initial.contextRevision + 1n);

      expect(
        await prisma.authSession.count({
          where: {
            browserContextId: context.id,
            isContextAuthoritative: true,
          },
        }),
      ).toBe(0);
    }, 20_000);

    it('rejects historical refresh credentials during durable logout', async () => {
      const f = await refreshFixture();
      const rotated = await f.rotate();

      await f.assertRotated(rotated);

      const contextProof = {
        ...f.proof.context,
        expectedRevision: rotated.contextRevision,
      };

      await acknowledgementService().acknowledge(
        {
          ...f.proof,
          context: contextProof,
        },
        rotated.session.refreshToken,
        rotated.session.refreshCookieSlot,
      );

      const operation = await operations.prepareDurable(
        contextProof,
        'SESSION_LOGOUT',
        randomUUID(),
      );

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        'SESSION_LOGOUT',
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: 'SESSION_LOGOUT' as const,
      };

      const identity = {
        userId: f.f.userId,
        sessionId: f.initial.sessionId,
      };

      const service = new CoordinatedDurableLogoutService(
        prisma as unknown as PrismaService,
      );

      async function snapshot() {
        return {
          refresh: await f.snapshot(),
          logout: await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        };
      }

      const before = await snapshot();

      const historicalHash = createHash('sha256')
        .update(f.initial.refreshToken)
        .digest('hex');

      expect(before.refresh.history).toHaveLength(1);
      expect(before.refresh.history[0]?.tokenHash).toBe(historicalHash);
      expect(before.refresh.history[0]?.refreshCookieSlot).toBe(
        f.initial.refreshCookieSlot,
      );

      expect(before.refresh.session.refreshTokenHash).not.toBe(historicalHash);

      await expect(
        service.execute(
          identity,
          proof,
          {
            kind: 'RESTRICTED_ACCESS',
            refreshHash: historicalHash,
            refreshCookieSlot: f.initial.refreshCookieSlot,
          },
          new Date(Date.now() + 30_000),
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(await snapshot()).toEqual(before);

      await expect(
        service.execute(
          identity,
          proof,
          {
            kind: 'RESTRICTED_ACCESS',
            refreshHash: createHash('sha256')
              .update(rotated.session.refreshToken)
              .digest('hex'),
            refreshCookieSlot: rotated.session.refreshCookieSlot,
          },
          new Date(Date.now() + 30_000),
        ),
      ).resolves.toEqual({
        operationId: operation.id,
        contextRevision: rotated.contextRevision + 1n,
        ownedRefreshCookieSlot: rotated.session.refreshCookieSlot,
      });

      const after = await snapshot();

      expect(after.logout.status).toBe('COMMITTED');
      expect(after.logout.sessionId).toBe(identity.sessionId);
      expect(after.refresh.session.revokedAt).toBeInstanceOf(Date);
      expect(after.refresh.session.isContextAuthoritative).toBe(false);
      expect(after.refresh.history).toEqual(before.refresh.history);
      expect(after.refresh.operation).toEqual(before.refresh.operation);
      expect(after.refresh.context.revision).toBe(
        before.refresh.context.revision + 1n,
      );
      expect(after.refresh.session.expiresAt).toEqual(
        before.refresh.session.expiresAt,
      );
    }, 20_000);

    it('preserves another authoritative session of the same account during durable logout', async () => {
      const first = await logoutSecurityFixture();

      const prepared = await contexts.prepare();
      contextIds.push(prepared.id);

      const confirmed = await contexts.confirm(
        prepared.cookieSlot,
        prepared.credential,
      );

      const contextProof = {
        cookieSlot: prepared.cookieSlot,
        credential: prepared.credential,
        expectedRevision: confirmed.revision,
      };

      const loginOperation = await operations.prepare(
        contextProof,
        'EMAIL_LOGIN',
      );

      await operations.confirmCredential(
        contextProof,
        loginOperation.recoveryCookieSlot,
        loginOperation.recoveryCredential,
        'EMAIL_LOGIN',
      );

      const loginProof = {
        context: contextProof,
        recoveryCookieSlot: loginOperation.recoveryCookieSlot,
        recoveryCredential: loginOperation.recoveryCredential,
        expectedKind: 'EMAIL_LOGIN' as const,
      };

      const firstBefore = await first.snapshot();

      const userId = firstBefore.session.userId;
      const throttleKey = 'account:' + userId;

      const rows = await prisma.$queryRaw<Array<{ now: Date }>>`
        SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const createdAt = rows[0]!.now;

      const reservation = await prisma.authLoginAttempt.create({
        data: {
          throttleKey,
          status: 'RESERVED',
          createdAt,
          expiresAt: new Date(createdAt.getTime() + 60_000),
        },
      });

      const second = await sessions.createCoordinatedPasswordSession(
        userId,
        PASSWORD_HASH,
        reservation.id,
        loginProof,
      );

      await acknowledgementService().acknowledge(
        {
          ...loginProof,
          context: {
            ...contextProof,
            expectedRevision: second.contextRevision,
          },
        },
        second.refreshToken,
        second.refreshCookieSlot,
      );

      async function independentSnapshot() {
        return {
          session: await prisma.authSession.findUniqueOrThrow({
            where: { id: second.sessionId },
          }),
          operation: await prisma.authOperation.findUniqueOrThrow({
            where: { id: loginOperation.id },
          }),
          context: await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: prepared.id },
          }),
          history: await prisma.authRefreshTokenHistory.findMany({
            where: { sessionId: second.sessionId },
            orderBy: { consumedAt: 'asc' },
          }),
        };
      }

      const independent = await independentSnapshot();

      expect(independent.session.userId).toBe(userId);
      expect(independent.session.id).not.toBe(firstBefore.session.id);
      expect(independent.context.id).not.toBe(firstBefore.context.id);
      expect(independent.session.isContextAuthoritative).toBe(true);
      expect(independent.session.revokedAt).toBeNull();

      await expect(
        first.logout({
          userId,
          sessionId: second.sessionId,
        }),
      ).rejects.toMatchObject({ status: 401 });

      await first.assertUnchanged();

      expect(await independentSnapshot()).toEqual(independent);

      await first.logout();

      await first.assertCommitted();

      expect(await independentSnapshot()).toEqual(independent);
    }, 20_000);

    async function logoutSecurityFixture() {
      const f = await fixture();
      const initial = await execute(f);

      await acknowledgementService().acknowledge(
        {
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: initial.contextRevision,
          },
        },
        initial.refreshToken,
        initial.refreshCookieSlot,
      );

      const contextProof = {
        ...f.proof.context,
        expectedRevision: initial.contextRevision,
      };

      const operation = await operations.prepareDurable(
        contextProof,
        'SESSION_LOGOUT',
        randomUUID(),
      );

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        'SESSION_LOGOUT',
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: 'SESSION_LOGOUT' as const,
      };

      const service = new CoordinatedDurableLogoutService(
        prisma as unknown as PrismaService,
      );

      const before = await prisma.authSession.findUniqueOrThrow({
        where: { id: initial.sessionId },
      });

      expect(before.revokedAt).toBeNull();
      expect(before.isContextAuthoritative).toBe(true);

      const identity = Object.freeze({
        userId: before.userId,
        sessionId: before.id,
      });

      const authorization = { kind: 'VERIFIED_ACCESS' } as const;

      async function snapshot() {
        return {
          operation: await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
          session: await prisma.authSession.findUniqueOrThrow({
            where: { id: before.id },
          }),
          context: await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: before.browserContextId! },
          }),
        };
      }

      const original = await snapshot();

      function logout(
        suppliedIdentity = identity,
        suppliedProof = proof,
        suppliedAuthorization: Parameters<
          CoordinatedDurableLogoutService['execute']
        >[2] = authorization,
        target = service,
      ) {
        return target.execute(
          suppliedIdentity,
          suppliedProof,
          suppliedAuthorization,
          new Date(Date.now() + 30_000),
        );
      }

      async function assertUnchanged() {
        expect(await snapshot()).toEqual(original);
      }

      async function assertCommitted() {
        const after = await snapshot();

        expect(after.operation).toMatchObject({
          kind: 'SESSION_LOGOUT',
          status: 'COMMITTED',
          userId: identity.userId,
          sessionId: identity.sessionId,
          contextId: original.context.id,
          expectedContextRevision: original.context.revision,
          refreshOutcome: null,
          acknowledgedAt: null,
        });

        expect(after.operation.committedAt).toBeInstanceOf(Date);
        expect(after.session.revokedAt).toBeInstanceOf(Date);
        expect(after.session.isContextAuthoritative).toBe(false);

        expect(original.session.authorityReleasedAtRevision).toBeNull();

        expect(after.session).toEqual({
          ...original.session,
          revokedAt: after.session.revokedAt,
          isContextAuthoritative: false,
          authorityReleasedAtRevision: original.context.revision + 1n,
          updatedAt: after.session.updatedAt,
        });

        expect(after.context.revision).toBe(original.context.revision + 1n);

        expect(after.context.expiresAt).toEqual(original.context.expiresAt);

        expect(
          await prisma.authSession.count({
            where: {
              browserContextId: original.context.id,
              isContextAuthoritative: true,
            },
          }),
        ).toBe(0);
      }

      function restrictedAuthorization() {
        const refreshHash = original.session.refreshTokenHash;
        const refreshCookieSlot = original.session.refreshCookieSlot;

        if (!refreshHash || !refreshCookieSlot) {
          throw new Error('Missing authoritative refresh fixture');
        }

        return {
          kind: 'RESTRICTED_ACCESS' as const,
          refreshHash,
          refreshCookieSlot,
        };
      }

      return {
        identity,
        proof,
        authorization,
        original,
        logout,
        snapshot,
        assertUnchanged,
        assertCommitted,
        restrictedAuthorization,
      };
    }

    describe('Durable logout acknowledgement PostgreSQL', () => {
      function logoutAcknowledgementService(
        database = prisma as unknown as PrismaService,
      ) {
        return new AuthLogoutStatusService(database);
      }

      it('acknowledges exact committed logout without changing session or context', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();
        await f.assertCommitted();

        const before = await f.snapshot();

        const result = await logoutAcknowledgementService().acknowledge(
          f.proof,
        );

        expect(result).toEqual({
          operationId: before.operation.id,
          outcome: 'LOGOUT_ACKNOWLEDGED',
          originalRevision: f.original.context.revision,
          contextRevision: before.context.revision,
          acknowledgedAt: expect.any(Date),
        });

        const after = await f.snapshot();

        expect(after.context).toEqual(before.context);
        expect(after.session).toEqual(before.session);

        expect(after.operation).toEqual({
          ...before.operation,
          status: 'ACKNOWLEDGED',
          acknowledgedAt: result.acknowledgedAt,
          updatedAt: result.acknowledgedAt,
        });

        expect(result.acknowledgedAt.getTime()).toBeGreaterThanOrEqual(
          before.operation.committedAt!.getTime(),
        );

        expect(result.acknowledgedAt.getTime()).toBeLessThan(
          before.operation.expiresAt.getTime(),
        );
      }, 20_000);

      it('preserves original acknowledgement on repeated retry', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const service = logoutAcknowledgementService();
        const first = await service.acknowledge(f.proof);

        const acknowledged = await f.snapshot();

        const second = await service.acknowledge(f.proof);

        expect(second).toEqual(first);
        expect(await f.snapshot()).toEqual(acknowledged);
      }, 20_000);

      it('serializes concurrent logout acknowledgement retries', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();
        const service = logoutAcknowledgementService();

        const [first, second] = await Promise.all([
          service.acknowledge(f.proof),
          service.acknowledge(f.proof),
        ]);

        expect(second).toEqual(first);

        const after = await f.snapshot();

        expect(after.context).toEqual(before.context);
        expect(after.session).toEqual(before.session);

        expect(after.operation).toEqual({
          ...before.operation,
          status: 'ACKNOWLEDGED',
          acknowledgedAt: first.acknowledgedAt,
          updatedAt: first.acknowledgedAt,
        });
      }, 20_000);

      it('rejects acknowledgement of pending logout', async () => {
        const f = await logoutSecurityFixture();

        await expect(
          logoutAcknowledgementService().acknowledge(f.proof),
        ).rejects.toMatchObject({ status: 409 });

        await f.assertUnchanged();
      }, 20_000);

      it('rejects incorrect logout acknowledgement recovery credential', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();
        const credential = f.proof.recoveryCredential;

        if (typeof credential !== 'string') {
          throw new Error('Invalid recovery fixture');
        }

        await expect(
          logoutAcknowledgementService().acknowledge({
            ...f.proof,
            recoveryCredential:
              (credential.startsWith('A') ? 'B' : 'A') + credential.slice(1),
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects incorrect logout acknowledgement context credential', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();
        const credential = f.proof.context.credential;

        if (typeof credential !== 'string') {
          throw new Error('Invalid context fixture');
        }

        await expect(
          logoutAcknowledgementService().acknowledge({
            ...f.proof,
            context: {
              ...f.proof.context,
              credential:
                (credential.startsWith('A') ? 'B' : 'A') + credential.slice(1),
            },
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects cross-context logout acknowledgement substitution', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();

        await expect(
          logoutAcknowledgementService().acknowledge({
            ...f.proof,
            context: other.proof.context,
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
        await other.assertUnchanged();
      }, 20_000);

      it('rejects incorrect logout acknowledgement operation kind', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();

        await expect(
          logoutAcknowledgementService().acknowledge({
            ...f.proof,
            expectedKind: 'SESSION_REFRESH',
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rejects substituted logout acknowledgement revision', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();

        await expect(
          logoutAcknowledgementService().acknowledge({
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: before.context.revision,
            },
          }),
        ).rejects.toMatchObject({ status: 409 });

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('preserves unrelated authoritative sessions during logout acknowledgement', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();

        await logoutAcknowledgementService().acknowledge(f.proof);

        const after = await f.snapshot();

        expect(after.context).toEqual(before.context);
        expect(after.session).toEqual(before.session);

        await other.assertUnchanged();
      }, 20_000);

      it('preserves the existing read-only status boundary after acknowledgement', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const service = logoutAcknowledgementService();

        const first = await service.acknowledge(f.proof);
        const before = await f.snapshot();

        await expect(service.status(f.proof)).rejects.toMatchObject({
          status: 409,
        });

        expect(await service.acknowledge(f.proof)).toEqual(first);

        expect(await f.snapshot()).toEqual(before);
      }, 20_000);

      it('rolls back logout acknowledgement after injected persistence failure', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const before = await f.snapshot();
        let injected = false;

        const database = prisma.$extends({
          query: {
            async $queryRaw({ args, query }) {
              const result = await query(args);

              if (
                Array.isArray(result) &&
                result.some(
                  (row) =>
                    row &&
                    typeof row === 'object' &&
                    'acknowledgedAt' in row &&
                    row.acknowledgedAt instanceof Date,
                )
              ) {
                injected = true;

                throw new Error('Synthetic logout acknowledgement failure');
              }

              return result;
            },
          },
        }) as unknown as PrismaService;

        await expect(
          logoutAcknowledgementService(database).acknowledge(f.proof),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);
        expect(await f.snapshot()).toEqual(before);

        const result = await logoutAcknowledgementService().acknowledge(
          f.proof,
        );

        expect(result.outcome).toBe('LOGOUT_ACKNOWLEDGED');

        const after = await f.snapshot();

        expect(after.context).toEqual(before.context);
        expect(after.session).toEqual(before.session);
        expect(after.operation.status).toBe('ACKNOWLEDGED');
      }, 20_000);
    });

    describe('Durable logout recovery PostgreSQL', () => {
      function statusService() {
        return new AuthLogoutStatusService(prisma as unknown as PrismaService);
      }

      it('recovers pending logout without mutation', async () => {
        const f = await logoutSecurityFixture();

        expect(await statusService().status(f.proof)).toEqual({
          operationId: f.original.operation.id,
          outcome: 'PENDING',
          originalRevision: f.original.context.revision,
          contextRevision: f.original.context.revision,
        });

        await f.assertUnchanged();
      }, 20_000);

      it('recovers committed logout after an interrupted response', async () => {
        const f = await logoutSecurityFixture();

        // Deliberately discard the successful execution response.
        await f.logout();

        await f.assertCommitted();

        const committed = await f.snapshot();

        expect(await statusService().status(f.proof)).toEqual({
          operationId: f.original.operation.id,
          outcome: 'LOGOUT_COMMITTED',
          originalRevision: f.original.context.revision,
          contextRevision: f.original.context.revision + 1n,
        });

        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);

      it('preserves committed evidence during repeated recovery', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const committed = await f.snapshot();
        const service = statusService();

        const first = await service.status(f.proof);
        const second = await service.status(f.proof);

        expect(first.outcome).toBe('LOGOUT_COMMITTED');
        expect(second).toEqual(first);
        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);

      it('rejects incorrect logout recovery status credentials', async () => {
        const f = await logoutSecurityFixture();

        const credential = f.proof.recoveryCredential;

        await expect(
          statusService().status({
            ...f.proof,
            recoveryCredential:
              (credential.startsWith('A') ? 'B' : 'A') + credential.slice(1),
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('rejects incorrect logout recovery context credentials', async () => {
        const f = await logoutSecurityFixture();

        const credential = f.proof.context.credential;

        if (typeof credential !== 'string') {
          throw new Error('Invalid fixture credential');
        }

        await expect(
          statusService().status({
            ...f.proof,
            context: {
              ...f.proof.context,
              credential:
                (credential.startsWith('A') ? 'B' : 'A') + credential.slice(1),
            },
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('rejects cross-context logout recovery substitution', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await expect(
          statusService().status({
            ...f.proof,
            context: other.proof.context,
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
        await other.assertUnchanged();
      }, 20_000);

      it('rejects another operation kind during logout recovery', async () => {
        const f = await logoutSecurityFixture();

        await expect(
          statusService().status({
            ...f.proof,
            expectedKind: 'SESSION_REFRESH',
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('requires original revision for committed logout recovery', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();

        const committed = await f.snapshot();

        await expect(
          statusService().status({
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: f.original.context.revision + 1n,
            },
          }),
        ).rejects.toMatchObject({ status: 409 });

        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);

      it('preserves unrelated sessions during logout recovery', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await f.logout();

        const committed = await f.snapshot();

        expect((await statusService().status(f.proof)).outcome).toBe(
          'LOGOUT_COMMITTED',
        );

        expect(await f.snapshot()).toEqual(committed);

        await other.assertUnchanged();
      }, 20_000);

      it('observes committed evidence after concurrent logout and recovery', async () => {
        const f = await logoutSecurityFixture();

        const service = statusService();

        const [logout, observed] = await Promise.all([
          f.logout(),
          service.status(f.proof),
        ]);

        expect(logout.contextRevision).toBe(f.original.context.revision + 1n);

        expect(['PENDING', 'LOGOUT_COMMITTED']).toContain(observed.outcome);

        await f.assertCommitted();

        const committed = await f.snapshot();

        expect(await service.status(f.proof)).toEqual({
          operationId: f.original.operation.id,
          outcome: 'LOGOUT_COMMITTED',
          originalRevision: f.original.context.revision,
          contextRevision: f.original.context.revision + 1n,
        });

        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);
    });

    describe('Durable logout security PostgreSQL', () => {
      it('rejects duplicate logout without further mutation', async () => {
        const f = await logoutSecurityFixture();

        await f.logout();
        await f.assertCommitted();

        const committed = await f.snapshot();

        await expect(f.logout()).rejects.toMatchObject({
          status: 409,
        });

        expect(await f.snapshot()).toEqual(committed);
      }, 20_000);

      it('allows exactly one concurrent logout execution', async () => {
        const f = await logoutSecurityFixture();

        const results = await Promise.allSettled([f.logout(), f.logout()]);

        const success = results.filter(
          (result) => result.status === 'fulfilled',
        );

        const failure = results.filter(
          (result) => result.status === 'rejected',
        );

        expect(success).toHaveLength(1);
        expect(failure).toHaveLength(1);

        expect(failure[0]?.reason).toMatchObject({
          status: 409,
        });

        expect(success[0]?.value).toEqual({
          operationId: f.original.operation.id,
          contextRevision: f.original.context.revision + 1n,
          ownedRefreshCookieSlot: f.original.session.refreshCookieSlot,
        });

        await f.assertCommitted();
      }, 20_000);

      it('rejects incorrect logout recovery credentials', async () => {
        const f = await logoutSecurityFixture();

        const credential = f.proof.recoveryCredential;
        const replacement = credential.startsWith('A') ? 'B' : 'A';

        await expect(
          f.logout(f.identity, {
            ...f.proof,
            recoveryCredential: replacement + credential.slice(1),
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('rejects an unrelated logout session identity', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await expect(f.logout(other.identity)).rejects.toMatchObject({
          status: 401,
        });

        await f.assertUnchanged();
        await other.assertUnchanged();
      }, 20_000);

      it('rejects an incorrect restricted logout refresh hash', async () => {
        const f = await logoutSecurityFixture();
        const authorization = f.restrictedAuthorization();

        const wrongHash =
          authorization.refreshHash === '0'.repeat(64)
            ? '1'.repeat(64)
            : '0'.repeat(64);

        await expect(
          f.logout(f.identity, f.proof, {
            ...authorization,
            refreshHash: wrongHash,
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('rejects an incorrect restricted logout refresh slot', async () => {
        const f = await logoutSecurityFixture();
        const authorization = f.restrictedAuthorization();

        const wrongSlot =
          authorization.refreshCookieSlot === '0'.repeat(64)
            ? '1'.repeat(64)
            : '0'.repeat(64);

        await expect(
          f.logout(f.identity, f.proof, {
            ...authorization,
            refreshCookieSlot: wrongSlot,
          }),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      }, 20_000);

      it('accepts the exact current restricted logout credential', async () => {
        const f = await logoutSecurityFixture();

        await f.logout(f.identity, f.proof, f.restrictedAuthorization());

        await f.assertCommitted();
      }, 20_000);

      it('preserves an unrelated session during durable logout', async () => {
        const f = await logoutSecurityFixture();
        const other = await logoutSecurityFixture();

        await f.logout();

        await f.assertCommitted();
        await other.assertUnchanged();
      }, 20_000);

      it('rolls back durable logout after completion SQL and permits retry', async () => {
        const f = await logoutSecurityFixture();

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            async $queryRaw({ args, query }) {
              const result = await query(args);

              if (
                Array.isArray(result) &&
                result.some(
                  (row) =>
                    row &&
                    typeof row === 'object' &&
                    'committedAt' in row &&
                    row.committedAt instanceof Date &&
                    'sessionId' in row &&
                    row.sessionId === f.identity.sessionId,
                )
              ) {
                injected = true;
                throw new Error('Synthetic durable logout completion failure');
              }

              return result;
            },
          },
        });

        const failingService = new CoordinatedDurableLogoutService(
          failingClient as unknown as PrismaService,
        );

        await expect(
          f.logout(f.identity, f.proof, f.authorization, failingService),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await f.assertUnchanged();

        await f.logout();
        await f.assertCommitted();
      }, 20_000);
    });

    async function assertRollback(f: Fixture) {
      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.contextId },
      });

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      expect(context.status).toBe('ACTIVE');
      expect(context.revision).toBe(1n);
      expect(context.expiresAt).toEqual(f.originalContextExpiry);
      expect(operation.expiresAt).toEqual(f.originalOperationExpiry);

      expect(operation.status).toBe('PREPARED');
      expect(operation.processingDeadlineAt).toBeNull();
      expect(operation.committedAt).toBeNull();
      expect(operation.userId).toBeNull();
      expect(operation.sessionId).toBeNull();

      expect(
        await prisma.authSession.count({
          where: {
            browserContextId: f.contextId,
          },
        }),
      ).toBe(0);

      expect(
        await prisma.authLoginAttempt.findUnique({
          where: { id: f.reservationId },
        }),
      ).not.toBeNull();
    }

    it('diagnostic: directly executes the real fencing policy', async () => {
      const f = await fixture();

      const { beginLockedOperation } =
        await import('../operation/auth-operation-fencing.policy.js');

      const rollback = new Error('CHECKPOINT18_DIAGNOSTIC_ROLLBACK');

      try {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            SET LOCAL lock_timeout = '3s'
          `;

          const context = await tx.authBrowserContext.findUniqueOrThrow({
            where: { id: f.contextId },
          });

          const operation = await tx.authOperation.findUniqueOrThrow({
            where: { id: f.operationId },
          });

          const clock = await tx.$queryRaw<
            Array<{ now: Date }>
          >`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`;

          console.log('SAFE_FENCING_DIAGNOSTIC', {
            contextStatus: context.status,
            contextRevision: String(context.revision),
            contextCreatedAt: context.createdAt.toISOString(),
            contextExpiresAt: context.expiresAt.toISOString(),
            operationKind: operation.kind,
            operationStatus: operation.status,
            operationRevision: String(operation.expectedContextRevision),
            operationCreatedAt: operation.createdAt.toISOString(),
            operationExpiresAt: operation.expiresAt.toISOString(),
            credentialConfirmedAt:
              operation.credentialConfirmedAt?.toISOString(),
            processingDeadlineAt: operation.processingDeadlineAt?.toISOString(),
            databaseNow: clock[0]?.now.toISOString(),
            applicationNow: new Date().toISOString(),
            operationLifetimeMs:
              operation.expiresAt.getTime() - operation.createdAt.getTime(),
          });

          const fence = await beginLockedOperation(
            tx,
            new BrowserContextCredentialService(),
            f.proof,
            new Date(Date.now() + 10_000),
          );

          console.log('FENCING_SUCCEEDED', {
            kind: fence.kind,
            revision: String(fence.revision),
          });

          throw rollback;
        });

        throw new Error('Diagnostic transaction unexpectedly committed.');
      } catch (error) {
        if (error !== rollback) {
          throw error;
        }
      }

      await assertRollback(f);
    }, 20_000);

    it('persists confirmed context and operation', async () => {
      const f = await fixture();

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.contextId },
      });

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      expect(context.status).toBe('ACTIVE');
      expect(context.revision).toBe(1n);

      expect(operation.status).toBe('PREPARED');
      expect(operation.kind).toBe('EMAIL_LOGIN');
      expect(operation.contextId).toBe(f.contextId);
      expect(operation.expectedContextRevision).toBe(1n);
      expect(operation.credentialConfirmedAt).not.toBeNull();

      expect(context.credentialHash).toBe(
        createHash('sha256').update(f.proof.context.credential).digest('hex'),
      );

      expect(operation.recoveryTokenHash).toBe(
        createHash('sha256').update(f.proof.recoveryCredential).digest('hex'),
      );
    });

    it('commits session, reservation, outcome and revision', async () => {
      const f = await fixture();

      const result = await execute(f);

      const session = await prisma.authSession.findUniqueOrThrow({
        where: { id: result.sessionId },
      });

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.contextId },
      });

      expect(session.userId).toBe(f.userId);
      expect(session.browserContextId).toBe(f.contextId);
      expect(session.creationOperationId).toBe(f.operationId);
      expect(session.isContextAuthoritative).toBe(true);
      expect(session.refreshGeneration).toBe(0n);
      expect(session.revokedAt).toBeNull();

      expect(session.refreshCookieSlot).toBe(result.refreshCookieSlot);

      expect(session.refreshTokenHash).toBe(
        createHash('sha256').update(result.refreshToken).digest('hex'),
      );

      expect(session.refreshTokenHash).not.toBe(result.refreshToken);

      expect(session.expiresAt.getTime() - session.createdAt.getTime()).toBe(
        TTL_SECONDS * 1000,
      );

      expect(operation.status).toBe('COMMITTED');
      expect(operation.userId).toBe(f.userId);
      expect(operation.sessionId).toBe(session.id);
      expect(operation.committedAt).not.toBeNull();

      expect(context.revision).toBe(2n);
      expect(result.contextRevision).toBe(2n);
      expect(context.expiresAt).toEqual(session.expiresAt);
      expect(context.expiresAt.getTime()).toBeGreaterThan(
        f.originalContextExpiry.getTime(),
      );
      expect(operation.expiresAt).toEqual(f.originalOperationExpiry);
      expect(
        operation.expiresAt.getTime() - operation.createdAt.getTime(),
      ).toBe(86400000);

      expect(
        await prisma.authLoginAttempt.findUnique({
          where: { id: f.reservationId },
        }),
      ).toBeNull();

      expect(result).not.toHaveProperty('refreshTokenHash');
      expect(result).not.toHaveProperty('passwordHash');
    });

    it('rejects repeated execution after commit', async () => {
      const f = await fixture();

      const first = await execute(f);

      await expect(execute(f)).rejects.toMatchObject({
        status: 409,
      });

      const persisted = await prisma.authSession.findMany({
        where: {
          browserContextId: f.contextId,
        },
      });

      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.id).toBe(first.sessionId);
    });

    it('rolls back fencing on changed password hash', async () => {
      const f = await fixture();

      await expect(execute(f, DIFFERENT_PASSWORD_HASH)).rejects.toMatchObject({
        status: 401,
      });

      await assertRollback(f);
    });

    it('rolls back fencing on missing reservation', async () => {
      const f = await fixture();

      await expect(
        execute(f, PASSWORD_HASH, randomUUID()),
      ).rejects.toMatchObject({
        status: 401,
      });

      await assertRollback(f);
    });

    it('rejects an incorrect recovery credential', async () => {
      const f = await fixture();

      const incorrect = new BrowserContextCredentialService().generate();

      await expect(
        sessions.createCoordinatedPasswordSession(
          f.userId,
          PASSWORD_HASH,
          f.reservationId,
          {
            ...f.proof,
            recoveryCredential: incorrect.credential,
          },
        ),
      ).rejects.toMatchObject({
        status: 401,
      });

      await assertRollback(f);
    });

    it.each(['after-session-insert', 'after-context-update'] as const)(
      'rolls back all persisted mutations on failure %s',
      async (failurePoint) => {
        const f = await fixture();

        let injected = false;

        const injectedError = new Error(
          'CHECKPOINT18_INJECTED_TRANSACTION_FAILURE',
        );

        const failingClient = prisma.$extends({
          query: {
            authSession: {
              async create({ args, query }) {
                const result = await query(args);

                if (failurePoint === 'after-session-insert') {
                  injected = true;
                  throw injectedError;
                }

                return result;
              },
            },

            authBrowserContext: {
              async updateMany({ args, query }) {
                const result = await query(args);

                if (
                  failurePoint === 'after-context-update' &&
                  result.count === 1
                ) {
                  injected = true;
                  throw injectedError;
                }

                return result;
              },
            },
          },
        });

        const failingSessions = new SessionCreationService(
          failingClient as unknown as PrismaService,
          new RefreshTokenService(),
          {
            refreshTokenTtlSeconds: TTL_SECONDS,
          } as ConstructorParameters<typeof SessionCreationService>[2],
        );

        await expect(
          failingSessions.createCoordinatedPasswordSession(
            f.userId,
            PASSWORD_HASH,
            f.reservationId,
            f.proof,
          ),
        ).rejects.toMatchObject({
          status: 503,
        });

        expect(injected).toBe(true);

        await assertRollback(f);

        // A confirmed rollback must leave the original
        // operation and reservation usable.
        const result = await execute(f);

        const persisted = await prisma.authSession.findUniqueOrThrow({
          where: { id: result.sessionId },
        });

        const context = await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.contextId },
        });

        expect(context.revision).toBe(2n);
        expect(context.expiresAt).toEqual(persisted.expiresAt);

        expect(
          await prisma.authSession.count({
            where: { browserContextId: f.contextId },
          }),
        ).toBe(1);

        expect(
          await prisma.authLoginAttempt.findUnique({
            where: { id: f.reservationId },
          }),
        ).toBeNull();
      },
      20_000,
    );

    it('enforces UTC on the actual application database connection', async () => {
      const url = process.env.CHECKPOINT18_DATABASE_URL;

      if (!url) {
        throw new Error('Isolated database URL required.');
      }

      const previousUrl = process.env.DATABASE_URL;

      const { PrismaService: ApplicationPrismaService } =
        await import('../../prisma.service.js');

      process.env.DATABASE_URL = url;

      let applicationDatabase:
        InstanceType<typeof ApplicationPrismaService> | undefined;

      try {
        applicationDatabase = new ApplicationPrismaService();

        await applicationDatabase.$connect();

        const identity = await applicationDatabase.$queryRaw<
          Array<{ database: string; oid: number; timezone: string }>
        >`
          SELECT
            current_database()::text AS database,
            oid::integer AS oid,
            current_setting('TimeZone') AS timezone
          FROM pg_database
          WHERE datname = current_database()
        `;

        expect(identity).toEqual([
          {
            database: EXPECTED_DATABASE,
            oid: EXPECTED_OID,
            timezone: 'UTC',
          },
        ]);

        await applicationDatabase.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            Array<{
              timezone: string;
              generatedDefault: Date;
              normalizedDefault: Date;
            }>
          >`
            SELECT
              current_setting('TimeZone') AS timezone,
              CURRENT_TIMESTAMP::timestamp AS "generatedDefault",
              CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
                AS "normalizedDefault"
          `;

          expect(rows).toHaveLength(1);
          expect(rows[0]?.timezone).toBe('UTC');

          expect(rows[0]?.generatedDefault).toEqual(rows[0]?.normalizedDefault);
        });
      } finally {
        try {
          await applicationDatabase?.$disconnect();
        } finally {
          if (previousUrl === undefined) {
            delete process.env.DATABASE_URL;
          } else {
            process.env.DATABASE_URL = previousUrl;
          }
        }
      }
    }, 20_000);

    async function googleFixture(consumeChallenge = true) {
      const subject = '18Ab' + randomUUID().replace(/-/g, '');

      const f = await fixture('GOOGLE_LOGIN', consumeChallenge, subject);

      await prisma.authIdentity.create({
        data: {
          userId: f.userId,
          provider: 'GOOGLE',
          providerUserId: subject,
        },
      });

      return { ...f, subject };
    }

    type GoogleFixture = Awaited<ReturnType<typeof googleFixture>>;

    async function executeGoogle(f: GoogleFixture, subject = f.subject) {
      return sessions.createCoordinatedGoogleSession(
        f.userId,
        subject,
        f.proof,
      );
    }

    async function assertGoogleCommit(
      f: GoogleFixture,
      result: Awaited<ReturnType<typeof executeGoogle>>,
    ) {
      const session = await prisma.authSession.findUniqueOrThrow({
        where: { id: result.sessionId },
      });

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.contextId },
      });

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      expect(result.userId).toBe(f.userId);
      expect(result.contextRevision).toBe(2n);
      expect(result.refreshGeneration).toBe(0n);

      expect(session.userId).toBe(f.userId);
      expect(session.browserContextId).toBe(f.contextId);
      expect(session.creationOperationId).toBe(f.operationId);
      expect(session.isContextAuthoritative).toBe(true);
      expect(session.refreshGeneration).toBe(0n);
      expect(session.revokedAt).toBeNull();

      expect(session.refreshCookieSlot).toBe(result.refreshCookieSlot);

      expect(session.refreshTokenHash).toBe(
        createHash('sha256').update(result.refreshToken).digest('hex'),
      );

      expect(session.refreshTokenHash).not.toBe(result.refreshToken);

      expect(session.expiresAt.getTime() - session.createdAt.getTime()).toBe(
        TTL_SECONDS * 1000,
      );

      expect(context.status).toBe('ACTIVE');
      expect(context.revision).toBe(2n);
      expect(context.expiresAt).toEqual(session.expiresAt);

      expect(operation.kind).toBe('GOOGLE_LOGIN');
      expect(operation.status).toBe('COMMITTED');
      expect(operation.userId).toBe(f.userId);
      expect(operation.sessionId).toBe(session.id);
      expect(operation.committedAt).not.toBeNull();
      expect(operation.acknowledgedAt).toBeNull();

      expect(operation.expiresAt).toEqual(f.originalOperationExpiry);

      expect(
        operation.expiresAt.getTime() - operation.createdAt.getTime(),
      ).toBe(86400000);

      // Google authentication must not consume a password
      // login reservation.
      expect(
        await prisma.authLoginAttempt.findUnique({
          where: { id: f.reservationId },
        }),
      ).not.toBeNull();

      expect(
        await prisma.authSession.count({
          where: { browserContextId: f.contextId },
        }),
      ).toBe(1);
    }

    async function assertPermanentConsumption(f: GoogleFixture) {
      const consumed = await prisma.authGoogleChallenge.findUniqueOrThrow({
        where: {
          consumptionOperationId: f.operationId,
        },
      });

      expect(consumed.consumedAt).toBeInstanceOf(Date);
      expect(consumed.consumptionGoogleSubject).toBe(f.subject);
      expect(consumed.operationId).not.toBe(f.operationId);

      expect(consumed.consumedAt!.getTime()).toBeGreaterThanOrEqual(
        consumed.createdAt.getTime(),
      );

      expect(consumed.consumedAt!.getTime()).toBeLessThan(
        consumed.expiresAt.getTime(),
      );

      const issuance = await prisma.authOperation.findUniqueOrThrow({
        where: { id: consumed.operationId! },
      });

      expect(issuance.status).toBe('ACKNOWLEDGED');
      expect(issuance.contextId).toBe(f.contextId);

      return consumed;
    }

    it('Google: rejects session creation without consumed challenge', async () => {
      const f = await googleFixture(false);

      await expect(executeGoogle(f)).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);

      expect(
        await prisma.authGoogleChallenge.count({
          where: {
            consumptionOperationId: f.operationId,
          },
        }),
      ).toBe(0);
    });

    it('Google: preserves consumption after identity rejection', async () => {
      const f = await googleFixture();

      const before = await assertPermanentConsumption(f);

      await expect(
        executeGoogle(f, '999999999999999999999'),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);

      expect(await assertPermanentConsumption(f)).toEqual(before);
    });

    it('Google: commits an authoritative session atomically', async () => {
      const f = await googleFixture();

      const result = await executeGoogle(f);

      await assertGoogleCommit(f, result);
      await assertPermanentConsumption(f);
    });

    it('Google: rejects case-substituted subjects', async () => {
      const f = await googleFixture();
      const before = await assertPermanentConsumption(f);

      await expect(
        executeGoogle(f, f.subject.toLowerCase()),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
      expect(await assertPermanentConsumption(f)).toEqual(before);
    });

    it('Google: rejects a different linked identity on the same account', async () => {
      const f = await googleFixture();
      const before = await assertPermanentConsumption(f);
      const otherSubject = 'Other-' + randomUUID();

      await prisma.authIdentity.create({
        data: {
          userId: f.userId,
          provider: 'GOOGLE',
          providerUserId: otherSubject,
        },
      });

      await expect(executeGoogle(f, otherSubject)).rejects.toMatchObject({
        status: 401,
      });

      await assertRollback(f);
      expect(await assertPermanentConsumption(f)).toEqual(before);
    });

    it('Google: rejects an unknown verified subject', async () => {
      const f = await googleFixture();

      await expect(
        executeGoogle(f, '999999999999999999999'),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
    });

    it('Google: rejects an identity belonging to another user', async () => {
      const f = await googleFixture();
      const other = await googleFixture();

      await expect(executeGoogle(f, other.subject)).rejects.toMatchObject({
        status: 401,
      });

      await assertRollback(f);
      await assertRollback(other);
    });

    it('Google: rejects a password operation proof', async () => {
      const f = await fixture();

      await expect(
        sessions.createCoordinatedGoogleSession(
          f.userId,
          '123456789012345678901',
          f.proof,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
    });

    it('Google: rejects an incorrect recovery credential', async () => {
      const f = await googleFixture();

      await expect(
        sessions.createCoordinatedGoogleSession(f.userId, f.subject, {
          ...f.proof,
          recoveryCredential: 'A'.repeat(43),
        }),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
    });

    it('Google: rejects repeated execution after commit', async () => {
      const f = await googleFixture();

      const result = await executeGoogle(f);

      await expect(executeGoogle(f)).rejects.toMatchObject({ status: 409 });

      await assertGoogleCommit(f, result);
    });

    it('Google: permits exactly one concurrent execution', async () => {
      const f = await googleFixture();

      const results = await Promise.allSettled([
        executeGoogle(f),
        executeGoogle(f),
      ]);

      const successes = results.filter(
        (result) => result.status === 'fulfilled',
      );

      const failures = results.filter((result) => result.status === 'rejected');

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      const success = successes[0];
      const failure = failures[0];

      if (success?.status !== 'fulfilled' || failure?.status !== 'rejected') {
        throw new Error('Unexpected concurrent outcome');
      }

      expect(failure.reason).toMatchObject({ status: 409 });

      await assertGoogleCommit(f, success.value);
    }, 20_000);

    it.each(['after-session-insert', 'after-context-update'] as const)(
      'Google: rolls back transaction failure %s',
      async (failurePoint) => {
        const f = await googleFixture();

        const consumedBefore = await assertPermanentConsumption(f);

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            authSession: {
              async create({ args, query }) {
                const result = await query(args);

                if (failurePoint === 'after-session-insert') {
                  injected = true;
                  throw new Error('Synthetic rollback failure');
                }

                return result;
              },
            },

            authBrowserContext: {
              async updateMany({ args, query }) {
                const result = await query(args);

                if (
                  failurePoint === 'after-context-update' &&
                  result.count === 1
                ) {
                  injected = true;
                  throw new Error('Synthetic rollback failure');
                }

                return result;
              },
            },
          },
        });

        const failingSessions = new SessionCreationService(
          failingClient as unknown as PrismaService,
          new RefreshTokenService(),
          {
            refreshTokenTtlSeconds: TTL_SECONDS,
          } as ConstructorParameters<typeof SessionCreationService>[2],
        );

        await expect(
          failingSessions.createCoordinatedGoogleSession(
            f.userId,
            f.subject,
            f.proof,
          ),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await assertRollback(f);

        expect(await assertPermanentConsumption(f)).toEqual(consumedBefore);

        expect(
          await prisma.authIdentity.count({
            where: {
              userId: f.userId,
              provider: 'GOOGLE',
              providerUserId: f.subject,
            },
          }),
        ).toBe(1);

        const result = await executeGoogle(f);

        await assertGoogleCommit(f, result);
      },
      20_000,
    );

    async function refreshFixture(
      kind: 'SESSION_REFRESH' | 'SESSION_RESTORE' = 'SESSION_REFRESH',
    ) {
      const f = await fixture();
      const initial = await execute(f);

      // Test-only acknowledgement of the initial login.
      // Production acknowledgement is not activated here.
      await prisma.authOperation.update({
        where: { id: f.operationId },
        data: {
          status: 'ACKNOWLEDGED',
          acknowledgedAt: new Date(),
        },
      });

      const contextProof = {
        ...f.proof.context,
        expectedRevision: initial.contextRevision,
      };

      const operation = await operations.prepare(contextProof, kind);

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        kind,
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: kind,
      };

      const expected = {
        userId: f.userId,
        sessionId: initial.sessionId,
      };

      const limiter = new SessionRefreshRateLimitService({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 60_000,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      });

      function createService(
        database = prisma as unknown as PrismaService,
        rateLimiter = limiter,
      ) {
        return new CoordinatedRefreshService(
          database,
          new RefreshTokenService(),
          rateLimiter,
        );
      }

      const service = createService();

      async function snapshot() {
        return {
          session: await prisma.authSession.findUniqueOrThrow({
            where: { id: initial.sessionId },
          }),
          operation: await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
          context: await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: f.contextId },
          }),
          history: await prisma.authRefreshTokenHistory.findMany({
            where: { sessionId: initial.sessionId },
            orderBy: { consumedAt: 'asc' },
          }),
        };
      }

      const before = await snapshot();

      function rotate(
        token = initial.refreshToken,
        slot = initial.refreshCookieSlot,
        suppliedProof = proof,
        target = service,
      ) {
        return kind === 'SESSION_REFRESH'
          ? target.refresh(token, slot, suppliedProof, expected)
          : target.restore(token, slot, suppliedProof);
      }

      async function assertUnchanged() {
        expect(await snapshot()).toEqual(before);
      }

      async function assertRotated(result: Awaited<ReturnType<typeof rotate>>) {
        const after = await snapshot();

        expect(after.session.id).toBe(initial.sessionId);
        expect(after.session.userId).toBe(f.userId);
        expect(after.session.browserContextId).toBe(f.contextId);
        expect(after.session.isContextAuthoritative).toBe(true);
        expect(after.session.revokedAt).toBeNull();

        expect(after.session.createdAt).toEqual(before.session.createdAt);
        expect(after.session.expiresAt).toEqual(before.session.expiresAt);

        expect(after.session.refreshGeneration).toBe(1n);
        expect(result.session.refreshGeneration).toBe(1n);

        expect(result.session.refreshToken).not.toBe(initial.refreshToken);
        expect(result.session.refreshCookieSlot).not.toBe(
          initial.refreshCookieSlot,
        );

        expect(after.session.refreshCookieSlot).toBe(
          result.session.refreshCookieSlot,
        );

        expect(after.session.refreshTokenHash).toBe(
          createHash('sha256')
            .update(result.session.refreshToken)
            .digest('hex'),
        );

        expect(after.history).toHaveLength(1);
        expect(after.history[0]?.tokenHash).toBe(
          before.session.refreshTokenHash,
        );
        expect(after.history[0]?.refreshCookieSlot).toBe(
          initial.refreshCookieSlot,
        );
        expect(after.history[0]?.refreshGeneration).toBe(0n);
        expect(after.history[0]?.rotationOperationId).toBe(operation.id);

        expect(after.operation.status).toBe('COMMITTED');
        expect(after.operation.refreshOutcome).toBe('REFRESH_ROTATED');
        expect(after.operation.sessionId).toBe(initial.sessionId);
        expect(after.operation.userId).toBe(f.userId);
        expect(after.operation.expiresAt).toEqual(before.operation.expiresAt);

        expect(after.context.revision).toBe(initial.contextRevision + 1n);
        expect(result.contextRevision).toBe(after.context.revision);
        expect(after.context.expiresAt).toEqual(before.context.expiresAt);

        expect(
          await prisma.authSession.count({
            where: { browserContextId: f.contextId },
          }),
        ).toBe(1);
      }

      return {
        f,
        initial,
        operation,
        proof,
        expected,
        service,
        createService,
        rotate,
        snapshot,
        assertUnchanged,
        assertRotated,
      };
    }

    it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
      'rotates atomically through %s',
      async (kind) => {
        const f = await refreshFixture(kind);
        await f.assertRotated(await f.rotate());
      },
      20_000,
    );

    it('rejects an unknown refresh token', async () => {
      const f = await refreshFixture();
      const unknown = new RefreshTokenService().generate();

      await expect(f.rotate(unknown.token)).rejects.toMatchObject({
        status: 401,
      });

      await f.assertUnchanged();
    });

    it('rejects an unrelated refresh cookie slot', async () => {
      const f = await refreshFixture();
      const unrelated = new BrowserContextCredentialService().generate();

      await expect(
        f.rotate(f.initial.refreshToken, unrelated.cookieSlot),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects incorrect operation recovery credentials', async () => {
      const f = await refreshFixture();
      const unrelated = new BrowserContextCredentialService().generate();

      await expect(
        f.rotate(f.initial.refreshToken, f.initial.refreshCookieSlot, {
          ...f.proof,
          recoveryCredential: unrelated.credential,
        }),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects mismatched expected session identity', async () => {
      const f = await refreshFixture();

      await expect(
        f.service.refresh(
          f.initial.refreshToken,
          f.initial.refreshCookieSlot,
          f.proof,
          { ...f.expected, sessionId: randomUUID() },
        ),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects repeated execution of the committed operation', async () => {
      const f = await refreshFixture();
      const result = await f.rotate();
      const committed = await f.snapshot();

      await expect(f.rotate()).rejects.toMatchObject({ status: 409 });

      expect(await f.snapshot()).toEqual(committed);
      await f.assertRotated(result);
    });

    it('allows exactly one concurrent refresh execution', async () => {
      const f = await refreshFixture();

      const results = await Promise.allSettled([f.rotate(), f.rotate()]);

      const success = results.filter((r) => r.status === 'fulfilled');
      const failure = results.filter((r) => r.status === 'rejected');

      expect(success).toHaveLength(1);
      expect(failure).toHaveLength(1);
      expect(failure[0]?.reason).toMatchObject({ status: 409 });

      await f.assertRotated(success[0]!.value);
    }, 20_000);

    it('preserves state when refresh is rate limited', async () => {
      const f = await refreshFixture();

      class BlockedLimiter extends SessionRefreshRateLimitService {
        override async assertAllowed(): Promise<void> {
          throw new HttpException('Synthetic rate limit', 429);
        }
      }

      const limiter = new BlockedLimiter({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 60_000,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      });

      await expect(
        f.rotate(
          f.initial.refreshToken,
          f.initial.refreshCookieSlot,
          f.proof,
          f.createService(prisma as unknown as PrismaService, limiter),
        ),
      ).rejects.toMatchObject({ status: 429 });

      await f.assertUnchanged();
    });

    it('rolls back history insertion and permits retry', async () => {
      const f = await refreshFixture();
      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authRefreshTokenHistory: {
            async create({ args, query }) {
              await query(args);
              injected = true;
              throw new Error('Synthetic history insertion failure');
            },
          },
        },
      });

      await expect(
        f.rotate(
          f.initial.refreshToken,
          f.initial.refreshCookieSlot,
          f.proof,
          f.createService(failingClient as unknown as PrismaService),
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);
      await f.assertUnchanged();
      await f.assertRotated(await f.rotate());
    }, 20_000);

    describe('Acknowledged login restoration PostgreSQL', () => {
      async function setup() {
        const f = await refreshFixture('SESSION_RESTORE');

        const predecessor = Object.freeze({
          operationId: f.f.operationId,
          userId: f.expected.userId,
          sessionId: f.expected.sessionId,
        });

        function restore(
          identity = predecessor,
          token = f.initial.refreshToken,
          slot = f.initial.refreshCookieSlot,
          service = f.service,
        ) {
          return service.restoreAcknowledgedLogin(
            token,
            slot,
            f.proof,
            identity,
          );
        }

        return { ...f, predecessor, restore };
      }

      async function successorFixture() {
        const f = await setup();

        const rotated = await f.restore();

        await f.assertRotated(rotated);

        const original = await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.predecessor.operationId },
        });

        const contextId = original.contextId;
        const originalRevision = original.expectedContextRevision;

        if (
          typeof contextId !== 'string' ||
          typeof originalRevision !== 'bigint' ||
          originalRevision < 1n
        ) {
          throw new Error(
            'Expected coordinated predecessor context and revision.',
          );
        }

        const evidence = Object.freeze({
          contextId,
          successorOperationId: f.operation.id,
          originalRevision,
          currentRevision: rotated.contextRevision,
          predecessor: f.predecessor,
        });

        async function verify(supplied = evidence) {
          return prisma.$transaction(async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM "AuthBrowserContext"
              WHERE id = ${evidence.contextId}::uuid
              FOR UPDATE
            `;

            await tx.$queryRaw`
              SELECT id FROM "AuthOperation"
              WHERE id = ${evidence.successorOperationId}::uuid
              FOR UPDATE
            `;

            await tx.$queryRaw`
              SELECT id FROM "AuthOperation"
              WHERE id = ${evidence.predecessor.operationId}::uuid
              FOR UPDATE
            `;

            await tx.$queryRaw`
              SELECT id FROM "User"
              WHERE id = ${evidence.predecessor.userId}::uuid
              FOR UPDATE
            `;

            await tx.$queryRaw`
              SELECT id FROM "AuthSession"
              WHERE id = ${evidence.predecessor.sessionId}::uuid
              FOR UPDATE
            `;

            return verifyLockedRestorationSuccessor(tx, supplied);
          });
        }

        return { ...f, rotated, evidence, verify };
      }

      describe('Authenticated successor PostgreSQL reconciliation', () => {
        async function authenticatedFixture(acknowledge = true) {
          const f = await successorFixture();
          const service = acknowledgementService();

          const proof = {
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: f.rotated.contextRevision,
            },
          };

          if (acknowledge) {
            await service.acknowledge(
              proof,
              f.rotated.session.refreshToken,
              f.rotated.session.refreshCookieSlot,
            );
          }

          return { ...f, service, proof };
        }

        it('acknowledges the exact committed successor', async () => {
          const f = await authenticatedFixture(false);

          const result = await f.service.acknowledgeRestorationSuccessor(
            f.proof,
            () => f.rotated.session.refreshToken,
            f.predecessor,
            f.evidence.originalRevision,
          );

          expect(result).toEqual({
            acknowledged: true,
            outcome: 'SESSION',
          });

          const operation = await prisma.authOperation.findUniqueOrThrow({
            where: { id: f.operation.id },
          });

          expect(operation.status).toBe('ACKNOWLEDGED');

          const before = await f.snapshot();

          const metadata = await f.service.reconcileRestorationSuccessor(
            f.proof,
            () => f.rotated.session.refreshToken,
            f.predecessor,
            f.evidence.originalRevision,
          );

          expect(metadata).toMatchObject({
            userId: f.predecessor.userId,
            sessionId: f.predecessor.sessionId,
            refreshGeneration: 1n,
            refreshCookieSlot: f.rotated.session.refreshCookieSlot,
          });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('acknowledges an already acknowledged successor idempotently', async () => {
          const f = await authenticatedFixture();
          const before = await f.snapshot();

          await expect(
            f.service.acknowledgeRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision,
            ),
          ).resolves.toEqual({
            acknowledged: true,
            outcome: 'SESSION',
          });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it.each(['operationId', 'userId', 'sessionId'] as const)(
          'rejects incorrect acknowledgement predecessor %s',
          async (field) => {
            const f = await authenticatedFixture(false);
            const before = await f.snapshot();

            await expect(
              f.service.acknowledgeRestorationSuccessor(
                f.proof,
                () => f.rotated.session.refreshToken,
                {
                  ...f.predecessor,
                  [field]: randomUUID(),
                },
                f.evidence.originalRevision,
              ),
            ).rejects.toMatchObject({ status: 401 });

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );

        it.each([{ token: null }, { token: 'invalid-token' }])(
          'rejects invalid acknowledgement credentials %#',
          async ({ token }) => {
            const f = await authenticatedFixture(false);
            const before = await f.snapshot();

            await expect(
              f.service.acknowledgeRestorationSuccessor(
                f.proof,
                () => token,
                f.predecessor,
                f.evidence.originalRevision,
              ),
            ).rejects.toMatchObject({ status: 401 });

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );

        it('rejects acknowledgement without durable rotation history', async () => {
          const f = await authenticatedFixture(false);

          const deleted = await prisma.authRefreshTokenHistory.deleteMany({
            where: {
              rotationOperationId: f.operation.id,
            },
          });

          expect(deleted.count).toBe(1);

          const before = await f.snapshot();

          await expect(
            f.service.acknowledgeRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision,
            ),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('returns exact authoritative successor metadata without mutation', async () => {
          const f = await authenticatedFixture();
          const before = await f.snapshot();
          const slots: string[] = [];

          const result = await f.service.reconcileRestorationSuccessor(
            f.proof,
            (slot) => {
              slots.push(slot);
              return f.rotated.session.refreshToken;
            },
            f.predecessor,
            f.evidence.originalRevision,
          );

          expect(result).toMatchObject({
            operationId: f.operation.id,
            userId: f.predecessor.userId,
            sessionId: f.predecessor.sessionId,
            contextRevision: f.rotated.contextRevision,
            refreshCookieSlot: f.rotated.session.refreshCookieSlot,
            refreshGeneration: 1n,
          });

          expect(slots).toEqual([f.rotated.session.refreshCookieSlot]);

          expect(Object.isFrozen(result)).toBe(true);
          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('reconciles repeatedly without rotating credentials', async () => {
          const f = await authenticatedFixture();
          const before = await f.snapshot();

          const reconcile = () =>
            f.service.reconcileRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision,
            );

          const first = await reconcile();
          const second = await reconcile();

          expect(second).toEqual(first);
          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it.each(['operationId', 'userId', 'sessionId'] as const)(
          'rejects incorrect predecessor %s without mutation',
          async (field) => {
            const f = await authenticatedFixture();
            const before = await f.snapshot();

            await expect(
              f.service.reconcileRestorationSuccessor(
                f.proof,
                () => f.rotated.session.refreshToken,
                {
                  ...f.predecessor,
                  [field]: randomUUID(),
                },
                f.evidence.originalRevision,
              ),
            ).rejects.toMatchObject({ status: 401 });

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );

        it.each([{ token: null }, { token: 'invalid-token' }])(
          'rejects unavailable or incorrect refresh credentials %#',
          async ({ token }) => {
            const f = await authenticatedFixture();
            const before = await f.snapshot();

            await expect(
              f.service.reconcileRestorationSuccessor(
                f.proof,
                () => token,
                f.predecessor,
                f.evidence.originalRevision,
              ),
            ).rejects.toMatchObject({ status: 401 });

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );

        it('rejects incorrect original revision', async () => {
          const f = await authenticatedFixture();
          const before = await f.snapshot();

          await expect(
            f.service.reconcileRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision + 1n,
            ),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects an unacknowledged successor without mutation', async () => {
          const f = await authenticatedFixture(false);
          const before = await f.snapshot();

          await expect(
            f.service.reconcileRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision,
            ),
          ).rejects.toBeInstanceOf(HttpException);

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects missing rotation history despite valid credentials', async () => {
          const f = await authenticatedFixture();

          const deleted = await prisma.authRefreshTokenHistory.deleteMany({
            where: {
              rotationOperationId: f.operation.id,
            },
          });

          expect(deleted.count).toBe(1);

          const before = await f.snapshot();

          await expect(
            f.service.reconcileRestorationSuccessor(
              f.proof,
              () => f.rotated.session.refreshToken,
              f.predecessor,
              f.evidence.originalRevision,
            ),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);
      });

      describe('Durable successor PostgreSQL verification', () => {
        it('verifies a committed restoration without mutation', async () => {
          const f = await successorFixture();
          const before = await f.snapshot();

          await expect(f.verify()).resolves.toBeUndefined();

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('verifies an acknowledged restoration without mutation', async () => {
          const f = await successorFixture();

          await acknowledgementService().acknowledge(
            {
              ...f.proof,
              context: {
                ...f.proof.context,
                expectedRevision: f.rotated.contextRevision,
              },
            },
            f.rotated.session.refreshToken,
            f.rotated.session.refreshCookieSlot,
          );

          const before = await f.snapshot();

          await expect(f.verify()).resolves.toBeUndefined();

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it.each(['operationId', 'userId', 'sessionId'] as const)(
          'rejects incorrect predecessor %s',
          async (field) => {
            const f = await successorFixture();
            const before = await f.snapshot();

            await expect(
              f.verify({
                ...f.evidence,
                predecessor: {
                  ...f.predecessor,
                  [field]: randomUUID(),
                },
              }),
            ).rejects.toMatchObject({ status: 401 });

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );

        it('rejects an unrelated successor operation', async () => {
          const f = await successorFixture();
          const before = await f.snapshot();

          await expect(
            f.verify({
              ...f.evidence,
              successorOperationId: randomUUID(),
            }),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects an unrelated browser context', async () => {
          const f = await successorFixture();
          const before = await f.snapshot();

          await expect(
            f.verify({
              ...f.evidence,
              contextId: randomUUID(),
            }),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects incorrect but internally consistent revisions', async () => {
          const f = await successorFixture();
          const before = await f.snapshot();

          await expect(
            f.verify({
              ...f.evidence,
              originalRevision: f.evidence.originalRevision + 1n,
              currentRevision: f.evidence.currentRevision + 1n,
            }),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects missing durable rotation history', async () => {
          const f = await successorFixture();

          const deleted = await prisma.authRefreshTokenHistory.deleteMany({
            where: {
              rotationOperationId: f.operation.id,
            },
          });

          expect(deleted.count).toBe(1);

          const before = await f.snapshot();

          await expect(f.verify()).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);

        it('rejects incorrect historical refresh generation', async () => {
          const f = await successorFixture();

          const changed = await prisma.authRefreshTokenHistory.updateMany({
            where: {
              rotationOperationId: f.operation.id,
            },
            data: {
              refreshGeneration: 2n,
            },
          });

          expect(changed.count).toBe(1);

          const before = await f.snapshot();

          await expect(f.verify()).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);
        }, 20_000);
      });

      it('restores the exact acknowledged login session', async () => {
        const f = await setup();

        const result = await f.restore();

        await f.assertRotated(result);

        expect(result.session.userId).toBe(f.predecessor.userId);

        expect(result.session.sessionId).toBe(f.predecessor.sessionId);

        const original = await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.predecessor.operationId },
        });

        expect(original.status).toBe('ACKNOWLEDGED');
        expect(original.successorOperationId).toBeNull();
      }, 20_000);

      it.each(['operationId', 'userId', 'sessionId'] as const)(
        'rejects incorrect predecessor %s',
        async (field) => {
          const f = await setup();

          await expect(
            f.restore({
              ...f.predecessor,
              [field]: randomUUID(),
            }),
          ).rejects.toMatchObject({ status: 401 });

          await f.assertUnchanged();
        },
      );

      it('rejects an unknown refresh credential', async () => {
        const f = await setup();

        const unknown = new RefreshTokenService().generate();

        await expect(
          f.restore(f.predecessor, unknown.token),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      });

      it('rejects an unrelated refresh slot', async () => {
        const f = await setup();

        const unrelated = new BrowserContextCredentialService().generate();

        await expect(
          f.restore(
            f.predecessor,
            f.initial.refreshToken,
            unrelated.cookieSlot,
          ),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      });

      it('rejects repeated committed restoration', async () => {
        const f = await setup();

        const result = await f.restore();
        const committed = await f.snapshot();

        await expect(f.restore()).rejects.toMatchObject({ status: 409 });

        expect(await f.snapshot()).toEqual(committed);

        await f.assertRotated(result);
      });

      it('allows only one concurrent restoration', async () => {
        const f = await setup();

        const results = await Promise.allSettled([f.restore(), f.restore()]);

        const success = results.filter(
          (result) => result.status === 'fulfilled',
        );

        const failure = results.filter(
          (result) => result.status === 'rejected',
        );

        expect(success).toHaveLength(1);
        expect(failure).toHaveLength(1);

        expect(failure[0]?.reason).toMatchObject({ status: 409 });

        await f.assertRotated(success[0]!.value);
      }, 20_000);

      it.each(['historical', 'current'] as const)(
        'rejects repeated predecessor restoration using %s credentials',
        async (credentialKind) => {
          const f = await setup();

          const rotated = await f.restore();

          await f.assertRotated(rotated);

          await prisma.authOperation.update({
            where: { id: f.operation.id },
            data: {
              status: 'ACKNOWLEDGED',
              acknowledgedAt: new Date(),
            },
          });

          const contextProof = {
            ...f.proof.context,
            expectedRevision: rotated.contextRevision,
          };

          const operation = await operations.prepare(
            contextProof,
            'SESSION_RESTORE',
          );

          await operations.confirmCredential(
            contextProof,
            operation.recoveryCookieSlot,
            operation.recoveryCredential,
            'SESSION_RESTORE',
          );

          const proof = {
            context: contextProof,
            recoveryCookieSlot: operation.recoveryCookieSlot,
            recoveryCredential: operation.recoveryCredential,
            expectedKind: 'SESSION_RESTORE' as const,
          };

          const before = await f.snapshot();

          const operationBefore = await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          });

          const historical = credentialKind === 'historical';

          await expect(
            f.service.restoreAcknowledgedLogin(
              historical
                ? f.initial.refreshToken
                : rotated.session.refreshToken,
              historical
                ? f.initial.refreshCookieSlot
                : rotated.session.refreshCookieSlot,
              proof,
              f.predecessor,
            ),
          ).rejects.toMatchObject({ status: 401 });

          expect(await f.snapshot()).toEqual(before);

          expect(
            await prisma.authOperation.findUniqueOrThrow({
              where: { id: operation.id },
            }),
          ).toEqual(operationBefore);

          expect(before.session.revokedAt).toBeNull();

          expect(before.session.isContextAuthoritative).toBe(true);

          expect(before.session.refreshGeneration).toBe(1n);
        },
        20_000,
      );

      it('rolls back restoration after history insertion failure', async () => {
        const f = await setup();

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            authRefreshTokenHistory: {
              async create({ args, query }) {
                await query(args);
                injected = true;

                throw new Error('Synthetic restoration rollback failure');
              },
            },
          },
        });

        await expect(
          f.restore(
            f.predecessor,
            f.initial.refreshToken,
            f.initial.refreshCookieSlot,
            f.createService(failingClient as unknown as PrismaService),
          ),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await f.assertUnchanged();

        await f.assertRotated(await f.restore());
      }, 20_000);
    });

    async function replayFixture(
      kind: 'SESSION_REFRESH' | 'SESSION_RESTORE' = 'SESSION_REFRESH',
      ageHistory = true,
    ) {
      const f = await refreshFixture(kind);
      const rotated = await f.rotate();

      await f.assertRotated(rotated);

      // Test-only acknowledgement of the completed rotation.
      await prisma.authOperation.update({
        where: { id: f.operation.id },
        data: {
          status: 'ACKNOWLEDGED',
          acknowledgedAt: new Date(),
        },
      });

      if (ageHistory) {
        // Allow the real duplicate tolerance window to expire.
        // Preserve all persisted session and history timestamps.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 5_250);
        });
      }

      const contextProof = {
        ...f.proof.context,
        expectedRevision: rotated.contextRevision,
      };

      const operation = await operations.prepare(contextProof, kind);

      await operations.confirmCredential(
        contextProof,
        operation.recoveryCookieSlot,
        operation.recoveryCredential,
        kind,
      );

      const proof = {
        context: contextProof,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        recoveryCredential: operation.recoveryCredential,
        expectedKind: kind,
      };

      async function snapshot() {
        return {
          ...(await f.snapshot()),
          replayOperation: await prisma.authOperation.findUniqueOrThrow({
            where: { id: operation.id },
          }),
        };
      }

      const before = await snapshot();

      function replay(
        token = f.initial.refreshToken,
        slot = f.initial.refreshCookieSlot,
        suppliedProof = proof,
        target = f.service,
      ) {
        return kind === 'SESSION_REFRESH'
          ? target.refresh(token, slot, suppliedProof, f.expected)
          : target.restore(token, slot, suppliedProof);
      }

      async function assertUnchanged() {
        expect(await snapshot()).toEqual(before);
      }

      async function assertRevoked() {
        const after = await snapshot();

        expect(after.session.id).toBe(before.session.id);
        expect(after.session.userId).toBe(before.session.userId);
        expect(after.session.revokedAt).toBeInstanceOf(Date);
        expect(after.session.isContextAuthoritative).toBe(false);

        expect(after.session.refreshTokenHash).toBe(
          before.session.refreshTokenHash,
        );

        expect(after.session.refreshCookieSlot).toBe(
          before.session.refreshCookieSlot,
        );

        expect(after.session.refreshGeneration).toBe(
          before.session.refreshGeneration,
        );

        expect(after.session.createdAt).toEqual(before.session.createdAt);

        expect(after.session.expiresAt).toEqual(before.session.expiresAt);

        expect(after.history).toEqual(before.history);
        expect(after.operation).toEqual(before.operation);

        expect(after.replayOperation.status).toBe('COMMITTED');

        expect(after.replayOperation.refreshOutcome).toBe(
          'REFRESH_REPLAY_REVOKED',
        );

        expect(after.replayOperation.userId).toBe(before.session.userId);

        expect(after.replayOperation.sessionId).toBe(before.session.id);

        expect(after.replayOperation.committedAt).toBeInstanceOf(Date);

        expect(after.replayOperation.expiresAt).toEqual(
          before.replayOperation.expiresAt,
        );

        expect(after.context.revision).toBe(before.context.revision + 1n);

        expect(after.context.expiresAt).toEqual(before.context.expiresAt);

        expect(
          await prisma.authSession.count({
            where: { browserContextId: f.f.contextId },
          }),
        ).toBe(1);
      }

      return {
        f,
        rotated,
        operation,
        proof,
        replay,
        snapshot,
        assertUnchanged,
        assertRevoked,
      };
    }

    it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
      'durably revokes known historical replay through %s',
      async (kind) => {
        const f = await replayFixture(kind);

        await expect(f.replay()).rejects.toMatchObject({ status: 401 });

        await f.assertRevoked();
      },
      20_000,
    );

    it('preserves the session during duplicate tolerance', async () => {
      const f = await replayFixture('SESSION_REFRESH', false);

      await expect(f.replay()).rejects.toMatchObject({ status: 409 });

      await f.assertUnchanged();
    }, 20_000);

    it('rejects historical token with an incorrect slot', async () => {
      const f = await replayFixture();

      await expect(
        f.replay(f.f.initial.refreshToken, f.rotated.session.refreshCookieSlot),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    }, 20_000);

    it('rejects unknown tokens without replay revocation', async () => {
      const f = await replayFixture();
      const unknown = new RefreshTokenService().generate();

      await expect(f.replay(unknown.token)).rejects.toMatchObject({
        status: 401,
      });

      await f.assertUnchanged();
    }, 20_000);

    it('does not let rate limiting prevent replay revocation', async () => {
      const f = await replayFixture();
      let limiterCalls = 0;

      class BlockedLimiter extends SessionRefreshRateLimitService {
        override async assertAllowed(): Promise<void> {
          limiterCalls++;
          throw new HttpException('Synthetic rate limit', 429);
        }
      }

      const limiter = new BlockedLimiter({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 60_000,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      });

      await expect(
        f.replay(
          f.f.initial.refreshToken,
          f.f.initial.refreshCookieSlot,
          f.proof,
          f.f.createService(prisma as unknown as PrismaService, limiter),
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(limiterCalls).toBe(0);
      await f.assertRevoked();
    }, 20_000);

    it('preserves an unrelated authoritative session', async () => {
      const f = await replayFixture();
      const other = await refreshFixture();

      await expect(f.replay()).rejects.toMatchObject({ status: 401 });

      await f.assertRevoked();
      await other.assertUnchanged();
    }, 20_000);

    it('commits only one concurrent replay outcome', async () => {
      const f = await replayFixture();

      const results = await Promise.allSettled([f.replay(), f.replay()]);

      expect(results.every((r) => r.status === 'rejected')).toBe(true);

      const statuses = results
        .map((r) => (r.status === 'rejected' ? r.reason.status : 200))
        .sort();

      expect(statuses).toEqual([401, 409]);

      await f.assertRevoked();
    }, 20_000);

    it('rolls back replay revocation when outcome persistence fails', async () => {
      const f = await replayFixture();
      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const result = await query(args);

            if (
              Array.isArray(result) &&
              result.some(
                (row) =>
                  row &&
                  typeof row === 'object' &&
                  'revokedAt' in row &&
                  row.revokedAt instanceof Date &&
                  'id' in row &&
                  row.id === f.f.initial.sessionId,
              )
            ) {
              injected = true;
              throw new Error('Synthetic replay rollback failure');
            }

            return result;
          },
        },
      });

      await expect(
        f.replay(
          f.f.initial.refreshToken,
          f.f.initial.refreshCookieSlot,
          f.proof,
          f.f.createService(failingClient as unknown as PrismaService),
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);
      await f.assertUnchanged();

      await expect(f.replay()).rejects.toMatchObject({ status: 401 });

      await f.assertRevoked();
    }, 20_000);

    function acknowledgementService(
      database = prisma as unknown as PrismaService,
    ) {
      return new AuthSessionAcknowledgementService(
        database,
        new RefreshTokenService(),
      );
    }

    async function acknowledgementFixture() {
      const f = await fixture();
      const result = await execute(f);

      const proof = {
        ...f.proof,
        context: {
          ...f.proof.context,
          expectedRevision: result.contextRevision,
        },
      };

      async function snapshot() {
        return {
          operation: await prisma.authOperation.findUniqueOrThrow({
            where: { id: f.operationId },
          }),
          session: await prisma.authSession.findUniqueOrThrow({
            where: { id: result.sessionId },
          }),
          context: await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: f.contextId },
          }),
        };
      }

      const before = await snapshot();

      function acknowledge(
        suppliedProof = proof,
        token: unknown = result.refreshToken,
        slot: unknown = result.refreshCookieSlot,
        target = acknowledgementService(),
      ) {
        return target.acknowledge(suppliedProof, token, slot);
      }

      async function assertAcknowledged() {
        const after = await snapshot();

        expect(after.operation.status).toBe('ACKNOWLEDGED');
        expect(after.operation.acknowledgedAt).toBeInstanceOf(Date);

        expect(
          after.operation.acknowledgedAt!.getTime(),
        ).toBeGreaterThanOrEqual(before.operation.committedAt!.getTime());

        expect(after.operation.acknowledgedAt!.getTime()).toBeLessThan(
          before.operation.expiresAt.getTime(),
        );

        expect(after.operation).toEqual({
          ...before.operation,
          status: 'ACKNOWLEDGED',
          acknowledgedAt: after.operation.acknowledgedAt,
          updatedAt: after.operation.updatedAt,
        });

        expect(after.session).toEqual(before.session);
        expect(after.context).toEqual(before.context);

        return after;
      }

      return {
        f,
        result,
        proof,
        before,
        snapshot,
        acknowledge,
        assertAcknowledged,
      };
    }

    it('acknowledges a real password session', async () => {
      const f = await acknowledgementFixture();

      await expect(f.acknowledge()).resolves.toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      await f.assertAcknowledged();
    });

    it('acknowledges a real Google login session', async () => {
      const f = await googleFixture();
      const result = await executeGoogle(f);

      await assertGoogleCommit(f, result);

      const proof = {
        ...f.proof,
        context: {
          ...f.proof.context,
          expectedRevision: result.contextRevision,
        },
      };

      await expect(
        acknowledgementService().acknowledge(
          proof,
          result.refreshToken,
          result.refreshCookieSlot,
        ),
      ).resolves.toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      expect(operation.status).toBe('ACKNOWLEDGED');
      expect(operation.acknowledgedAt).toBeInstanceOf(Date);

      await assertPermanentConsumption(f);
    });

    describe('authoritative rotated-session reconciliation', () => {
      for (const kind of ['SESSION_REFRESH', 'SESSION_RESTORE'] as const) {
        it.each([
          'valid',
          'missing-cookie',
          'incorrect-cookie',
          'missing-history',
          'incorrect-generation',
        ] as const)(
          kind + ' reconciliation: %s',
          async (mode) => {
            const f = await refreshFixture(kind);
            const rotated = await f.rotate();

            await f.assertRotated(rotated);

            const proof = {
              ...f.proof,
              context: {
                ...f.proof.context,
                expectedRevision: rotated.contextRevision,
              },
            };

            const service = acknowledgementService();

            await expect(
              service.acknowledge(
                proof,
                rotated.session.refreshToken,
                rotated.session.refreshCookieSlot,
              ),
            ).resolves.toEqual({
              acknowledged: true,
              outcome: 'SESSION',
            });

            const acknowledged = await f.snapshot();

            if (mode === 'missing-history') {
              const deleted = await prisma.authRefreshTokenHistory.deleteMany({
                where: {
                  rotationOperationId: acknowledged.operation.id,
                },
              });

              expect(deleted.count).toBe(1);
            }

            if (mode === 'incorrect-generation') {
              const generation = acknowledged.session.refreshGeneration;

              if (typeof generation !== 'bigint') {
                throw new Error('Expected a coordinated refresh generation.');
              }

              const changed = await prisma.authRefreshTokenHistory.updateMany({
                where: {
                  rotationOperationId: acknowledged.operation.id,
                },
                data: {
                  refreshGeneration: generation + 1n,
                },
              });

              expect(changed.count).toBe(1);
            }

            const before = await f.snapshot();
            const slots: string[] = [];

            const reconcile = () =>
              service.reconcileWithAuthoritativeCookie(proof, (slot) => {
                slots.push(slot);

                if (mode === 'missing-cookie') {
                  return null;
                }

                if (mode === 'incorrect-cookie') {
                  return 'invalid-token';
                }

                return rotated.session.refreshToken;
              });

            if (mode === 'valid') {
              const result = await reconcile();

              expect(result).toEqual({
                operationId: before.operation.id,
                userId: before.session.userId,
                sessionId: before.session.id,
                contextRevision: before.context.revision,
                contextExpiresAt: before.context.expiresAt,
                sessionCreatedAt: before.session.createdAt,
                sessionExpiresAt: before.session.expiresAt,
                refreshCookieSlot: before.session.refreshCookieSlot,
                refreshGeneration: before.session.refreshGeneration,
              });

              expect(slots).toEqual([rotated.session.refreshCookieSlot]);

              expect(Object.isFrozen(result)).toBe(true);
            } else {
              await expect(reconcile()).rejects.toBeInstanceOf(HttpException);
            }

            expect(await f.snapshot()).toEqual(before);
          },
          20_000,
        );
      }
    });

    describe('authoritative acknowledged-session reconciliation', () => {
      it('returns only verified metadata without changing persistence', async () => {
        const f = await acknowledgementFixture();

        await f.acknowledge();

        const before = await f.snapshot();
        const slots: string[] = [];

        const result =
          await acknowledgementService().reconcileWithAuthoritativeCookie(
            f.proof,
            (slot) => {
              slots.push(slot);
              return f.result.refreshToken;
            },
          );

        expect(slots).toEqual([f.result.refreshCookieSlot]);

        expect(result).toEqual({
          operationId: before.operation.id,
          userId: before.session.userId,
          sessionId: before.session.id,
          contextRevision: before.context.revision,
          contextExpiresAt: before.context.expiresAt,
          sessionCreatedAt: before.session.createdAt,
          sessionExpiresAt: before.session.expiresAt,
          refreshCookieSlot: before.session.refreshCookieSlot,
          refreshGeneration: before.session.refreshGeneration,
        });

        expect(Object.isFrozen(result)).toBe(true);
        expect(await f.snapshot()).toEqual(before);
      });

      it('rejects reconciliation before acknowledgement', async () => {
        const f = await acknowledgementFixture();
        const before = await f.snapshot();

        await expect(
          acknowledgementService().reconcileWithAuthoritativeCookie(
            f.proof,
            () => f.result.refreshToken,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      });

      it.each(['missing', 'incorrect'] as const)(
        'rejects %s authoritative refresh credentials',
        async (mode) => {
          const f = await acknowledgementFixture();
          await f.acknowledge();

          const before = await f.snapshot();

          await expect(
            acknowledgementService().reconcileWithAuthoritativeCookie(
              f.proof,
              () => (mode === 'missing' ? null : 'invalid-token'),
            ),
          ).rejects.toBeInstanceOf(HttpException);

          expect(await f.snapshot()).toEqual(before);
        },
      );

      it('rejects a stale context revision without mutation', async () => {
        const f = await acknowledgementFixture();
        await f.acknowledge();

        const before = await f.snapshot();

        await expect(
          acknowledgementService().reconcileWithAuthoritativeCookie(
            {
              ...f.proof,
              context: {
                ...f.proof.context,
                expectedRevision: before.context.revision - 1n,
              },
            },
            () => f.result.refreshToken,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
      });

      it('rejects an unrelated session credential', async () => {
        const f = await acknowledgementFixture();
        const other = await acknowledgementFixture();

        await f.acknowledge();
        await other.acknowledge();

        const before = await f.snapshot();
        const otherBefore = await other.snapshot();

        await expect(
          acknowledgementService().reconcileWithAuthoritativeCookie(
            f.proof,
            () => other.result.refreshToken,
          ),
        ).rejects.toBeInstanceOf(HttpException);

        expect(await f.snapshot()).toEqual(before);
        expect(await other.snapshot()).toEqual(otherBefore);
      });

      it('supports repeated read-only reconciliation', async () => {
        const f = await acknowledgementFixture();
        await f.acknowledge();

        const before = await f.snapshot();
        const service = acknowledgementService();

        const results = await Promise.all([
          service.reconcileWithAuthoritativeCookie(
            f.proof,
            () => f.result.refreshToken,
          ),
          service.reconcileWithAuthoritativeCookie(
            f.proof,
            () => f.result.refreshToken,
          ),
        ]);

        expect(results[0]).toEqual(results[1]);
        expect(await f.snapshot()).toEqual(before);
      });
    });

    it('preserves the original acknowledgement on retry', async () => {
      const f = await acknowledgementFixture();

      await f.acknowledge();

      const acknowledged = await f.assertAcknowledged();

      await expect(f.acknowledge()).resolves.toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      expect(await f.snapshot()).toEqual(acknowledged);
    });

    it('serializes concurrent acknowledgements', async () => {
      const f = await acknowledgementFixture();

      const results = await Promise.all([f.acknowledge(), f.acknowledge()]);

      expect(results).toEqual([
        { acknowledged: true, outcome: 'SESSION' },
        { acknowledged: true, outcome: 'SESSION' },
      ]);

      await f.assertAcknowledged();
    }, 20_000);

    it('rejects incorrect acknowledgement refresh credentials', async () => {
      const f = await acknowledgementFixture();

      await expect(
        f.acknowledge(f.proof, new RefreshTokenService().generate().token),
      ).rejects.toMatchObject({ status: 401 });

      expect(await f.snapshot()).toEqual(f.before);
    });

    it('rejects an unrelated acknowledgement cookie slot', async () => {
      const f = await acknowledgementFixture();

      await expect(
        f.acknowledge(
          f.proof,
          f.result.refreshToken,
          new BrowserContextCredentialService().generate().cookieSlot,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(await f.snapshot()).toEqual(f.before);
    });

    it('rejects incorrect acknowledgement recovery credentials', async () => {
      const f = await acknowledgementFixture();

      await expect(
        f.acknowledge({
          ...f.proof,
          recoveryCredential: new BrowserContextCredentialService().generate()
            .credential,
        }),
      ).rejects.toMatchObject({ status: 401 });

      expect(await f.snapshot()).toEqual(f.before);
    });

    it('rejects stale acknowledgement context revisions', async () => {
      const f = await acknowledgementFixture();

      await expect(
        f.acknowledge({
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: f.proof.context.expectedRevision - 1n,
          },
        }),
      ).rejects.toMatchObject({ status: 409 });

      expect(await f.snapshot()).toEqual(f.before);
    });

    it('preserves unrelated sessions during acknowledgement', async () => {
      const f = await acknowledgementFixture();
      const other = await acknowledgementFixture();

      await f.acknowledge();
      await f.assertAcknowledged();

      expect(await other.snapshot()).toEqual(other.before);
    });

    it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
      'acknowledges rotated credentials for %s',
      async (kind) => {
        const f = await refreshFixture(kind);
        const result = await f.rotate();

        await f.assertRotated(result);

        const before = await f.snapshot();

        const proof = {
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: result.contextRevision,
          },
        };

        await expect(
          acknowledgementService().acknowledge(
            proof,
            result.session.refreshToken,
            result.session.refreshCookieSlot,
          ),
        ).resolves.toEqual({
          acknowledged: true,
          outcome: 'SESSION',
        });

        const after = await f.snapshot();

        expect(after.operation.status).toBe('ACKNOWLEDGED');
        expect(after.operation.refreshOutcome).toBe('REFRESH_ROTATED');
        expect(after.operation.acknowledgedAt).toBeInstanceOf(Date);

        expect(after.session).toEqual(before.session);
        expect(after.context).toEqual(before.context);
        expect(after.history).toEqual(before.history);
      },
      20_000,
    );

    it('rejects historical credentials during acknowledgement', async () => {
      const f = await refreshFixture();
      const result = await f.rotate();

      const before = await f.snapshot();

      await expect(
        acknowledgementService().acknowledge(
          {
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: result.contextRevision,
            },
          },
          f.initial.refreshToken,
          f.initial.refreshCookieSlot,
        ),
      ).rejects.toMatchObject({ status: 401 });

      expect(await f.snapshot()).toEqual(before);
    });

    it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
      'acknowledges durable replay revocation for %s',
      async (kind) => {
        const f = await replayFixture(kind);

        await expect(f.replay()).rejects.toMatchObject({ status: 401 });

        await f.assertRevoked();

        const before = await f.snapshot();

        const proof = {
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: before.context.revision,
          },
        };

        await expect(
          acknowledgementService().acknowledge(proof, null, null),
        ).resolves.toEqual({
          acknowledged: true,
          outcome: 'REVOKED',
        });

        const after = await f.snapshot();

        expect(after.replayOperation.status).toBe('ACKNOWLEDGED');

        expect(after.replayOperation.refreshOutcome).toBe(
          'REFRESH_REPLAY_REVOKED',
        );

        expect(after.replayOperation.acknowledgedAt).toBeInstanceOf(Date);

        expect(after.session).toEqual(before.session);
        expect(after.context).toEqual(before.context);
        expect(after.history).toEqual(before.history);
        expect(after.operation).toEqual(before.operation);
      },
      20_000,
    );

    it('rolls back acknowledgement persistence failure', async () => {
      const f = await acknowledgementFixture();
      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const result = await query(args);

            if (
              Array.isArray(result) &&
              result.length === 1 &&
              result.some(
                (row) =>
                  row &&
                  typeof row === 'object' &&
                  Object.keys(row).length === 1 &&
                  'id' in row &&
                  row.id === f.f.operationId,
              )
            ) {
              injected = true;
              throw new Error('Synthetic acknowledgement failure');
            }

            return result;
          },
        },
      });

      await expect(
        f.acknowledge(
          f.proof,
          f.result.refreshToken,
          f.result.refreshCookieSlot,
          acknowledgementService(failingClient as unknown as PrismaService),
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);
      expect(await f.snapshot()).toEqual(f.before);

      await f.acknowledge();
      await f.assertAcknowledged();
    }, 20_000);

    it('allows exactly one concurrent execution', async () => {
      const f = await fixture();

      const results = await Promise.allSettled([execute(f), execute(f)]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);

      const persisted = await prisma.authSession.findMany({
        where: {
          browserContextId: f.contextId,
        },
      });

      expect(persisted).toHaveLength(1);

      const operation = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.operationId },
      });

      expect(operation.status).toBe('COMMITTED');
      expect(operation.sessionId).toBe(persisted[0]?.id);

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.contextId },
      });

      expect(context.revision).toBe(2n);
      expect(context.expiresAt).toEqual(persisted[0]?.expiresAt);
      expect(operation.expiresAt).toEqual(f.originalOperationExpiry);
    }, 20_000);

    describe('email login failure finalization', () => {
      function failureService() {
        return new AuthOperationStatusService(
          prisma as unknown as PrismaService,
        );
      }

      async function operationSnapshot(f: Fixture) {
        return prisma.authOperation.findUniqueOrThrow({
          where: { id: f.operationId },
        });
      }

      async function contextSnapshot(f: Fixture) {
        return prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.contextId },
        });
      }

      it('finalizes a confirmed prepared email login without creating a session', async () => {
        const f = await fixture();
        const context = await contextSnapshot(f);
        const before = await operationSnapshot(f);

        const reservation = await prisma.authLoginAttempt.findUniqueOrThrow({
          where: { id: f.reservationId },
        });

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).resolves.toEqual({
          outcome: 'FAILED',
          contextRevision: context.revision,
        });

        const after = await operationSnapshot(f);

        expect(after.status).toBe('FAILED');
        expect(after.resolvedAt).toBeInstanceOf(Date);
        expect(after.processingDeadlineAt).toBeNull();
        expect(after.userId).toBeNull();
        expect(after.sessionId).toBeNull();
        expect(after.committedAt).toBeNull();
        expect(after.expiresAt).toEqual(before.expiresAt);

        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);

        expect(
          await prisma.authLoginAttempt.findUniqueOrThrow({
            where: { id: f.reservationId },
          }),
        ).toEqual(reservation);

        await expect(failureService().status(f.proof)).resolves.toEqual({
          outcome: 'FAILED',
          originalRevision: before.expectedContextRevision,
          contextRevision: context.revision,
        });
      });

      it('repeats confirmed failure finalization without another mutation', async () => {
        const f = await fixture();
        const service = failureService();

        const result = await service.finalizeEmailLoginFailure(f.proof);

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        await expect(
          service.finalizeEmailLoginFailure(f.proof),
        ).resolves.toEqual(result);

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);
      });

      it('fences subsequent password session creation', async () => {
        const f = await fixture();

        await failureService().finalizeEmailLoginFailure(f.proof);

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        await expect(execute(f)).rejects.toThrow();

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);
      });

      it('rejects failure finalization after a session commits', async () => {
        const f = await fixture();
        await execute(f);

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        const session = await prisma.authSession.findFirstOrThrow({
          where: { creationOperationId: f.operationId },
        });

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).rejects.toThrow();

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.findUniqueOrThrow({
            where: { id: session.id },
          }),
        ).toEqual(session);
      });

      it('rejects failure finalization during active processing', async () => {
        const f = await fixture();

        const clocks = await prisma.$queryRaw<Array<{ now: Date }>>`
          SELECT date_trunc(
            'milliseconds',
            clock_timestamp() AT TIME ZONE 'UTC'
          ) AS now
        `;

        expect(clocks).toHaveLength(1);

        const now = clocks[0]!.now;

        await prisma.authOperation.update({
          where: { id: f.operationId },
          data: {
            status: 'PROCESSING',
            processingDeadlineAt: new Date(now.getTime() + 10_000),
            updatedAt: now,
          },
        });

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).rejects.toMatchObject({ status: 409 });

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);
      });

      it('finalizes expired processing without committed mutations', async () => {
        const f = await fixture();

        const clocks = await prisma.$queryRaw<Array<{ now: Date }>>`
          SELECT date_trunc(
            'milliseconds',
            clock_timestamp() AT TIME ZONE 'UTC'
          ) AS now
        `;

        expect(clocks).toHaveLength(1);

        const now = clocks[0]!.now;

        await prisma.authOperation.update({
          where: { id: f.operationId },
          data: {
            status: 'PROCESSING',
            processingDeadlineAt: new Date(now.getTime() + 100),
            updatedAt: now,
          },
        });

        // Wait until the real database clock confirms expiry.
        const deadline = Date.now() + 5_000;

        let expired = false;

        while (Date.now() < deadline) {
          const rows = await prisma.$queryRaw<Array<{ expired: boolean }>>`
            SELECT
              "processingDeadlineAt" <=
              date_trunc(
                'milliseconds',
                clock_timestamp() AT TIME ZONE 'UTC'
              ) AS expired
            FROM "AuthOperation"
            WHERE id = ${f.operationId}::uuid
          `;

          if (rows[0]?.expired === true) {
            expired = true;
            break;
          }

          await new Promise((resolve) => setTimeout(resolve, 20));
        }

        expect(expired).toBe(true);

        const context = await contextSnapshot(f);

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).resolves.toEqual({
          outcome: 'FAILED',
          contextRevision: context.revision,
        });

        const operation = await operationSnapshot(f);

        expect(operation.status).toBe('FAILED');
        expect(operation.processingDeadlineAt).toBeNull();
        expect(operation.resolvedAt).toBeInstanceOf(Date);
        expect(operation.committedAt).toBeNull();
        expect(operation.sessionId).toBeNull();

        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);

        await expect(execute(f)).rejects.toThrow();
      }, 20_000);

      it('rejects failure finalization of an unconfirmed operation', async () => {
        const f = await fixture();

        await prisma.authOperation.update({
          where: { id: f.operationId },
          data: {
            credentialConfirmedAt: null,
          },
        });

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).rejects.toThrow();

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);
      });

      it('serializes concurrent failure finalization requests', async () => {
        const f = await fixture();
        const context = await contextSnapshot(f);

        let mutations = 0;

        const observedClient = prisma.$extends({
          query: {
            authOperation: {
              async updateMany({ args, query }) {
                const result = await query(args);

                if (args.data.status === 'FAILED') {
                  mutations += result.count;
                }

                return result;
              },
            },
          },
        });

        const service = new AuthOperationStatusService(
          observedClient as unknown as PrismaService,
        );

        const results = await Promise.all([
          service.finalizeEmailLoginFailure(f.proof),
          service.finalizeEmailLoginFailure(f.proof),
        ]);

        expect(results).toEqual([
          {
            outcome: 'FAILED',
            contextRevision: context.revision,
          },
          {
            outcome: 'FAILED',
            contextRevision: context.revision,
          },
        ]);

        expect(mutations).toBe(1);

        expect((await operationSnapshot(f)).status).toBe('FAILED');
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);
      }, 20_000);

      it('serializes failure finalization against password session creation', async () => {
        const f = await fixture();

        const beforeContext = await contextSnapshot(f);

        const results = await Promise.allSettled([
          failureService().finalizeEmailLoginFailure(f.proof),
          execute(f),
        ]);

        expect(
          results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(1);

        expect(
          results.filter((result) => result.status === 'rejected'),
        ).toHaveLength(1);

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        const createdSessions = await prisma.authSession.findMany({
          where: { creationOperationId: f.operationId },
        });

        if (results[0].status === 'fulfilled') {
          expect(operation.status).toBe('FAILED');
          expect(operation.sessionId).toBeNull();
          expect(operation.committedAt).toBeNull();
          expect(createdSessions).toHaveLength(0);
          expect(context).toEqual(beforeContext);
        } else {
          expect(operation.status).toBe('COMMITTED');
          expect(operation.committedAt).toBeInstanceOf(Date);
          expect(createdSessions).toHaveLength(1);
          expect(operation.sessionId).toBe(createdSessions[0]?.id);
          expect(context.revision).toBe(beforeContext.revision + 1n);
        }
      }, 20_000);

      it('rolls back failure finalization after the database mutation', async () => {
        const f = await fixture();

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        const reservation = await prisma.authLoginAttempt.findUniqueOrThrow({
          where: { id: f.reservationId },
        });

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            authOperation: {
              async updateMany({ args, query }) {
                const result = await query(args);

                if (args.data.status === 'FAILED' && result.count === 1) {
                  injected = true;
                  throw new Error('Synthetic failure after mutation');
                }

                return result;
              },
            },
          },
        });

        const service = new AuthOperationStatusService(
          failingClient as unknown as PrismaService,
        );

        await expect(
          service.finalizeEmailLoginFailure(f.proof),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);

        expect(
          await prisma.authLoginAttempt.findUniqueOrThrow({
            where: { id: f.reservationId },
          }),
        ).toEqual(reservation);

        expect(
          await prisma.authSession.count({
            where: { creationOperationId: f.operationId },
          }),
        ).toBe(0);

        await expect(
          failureService().finalizeEmailLoginFailure(f.proof),
        ).resolves.toEqual({
          outcome: 'FAILED',
          contextRevision: context.revision,
        });
      }, 20_000);

      it('preserves an independently established session during failure finalization', async () => {
        const independent = await fixture();

        const result = await execute(independent);

        const session = await prisma.authSession.findUniqueOrThrow({
          where: { id: result.sessionId },
        });

        const independentOperation = await operationSnapshot(independent);

        const independentContext = await contextSnapshot(independent);

        const f = await fixture();

        await failureService().finalizeEmailLoginFailure(f.proof);

        expect((await operationSnapshot(f)).status).toBe('FAILED');

        expect(
          await prisma.authSession.findUniqueOrThrow({
            where: { id: session.id },
          }),
        ).toEqual(session);

        expect(await operationSnapshot(independent)).toEqual(
          independentOperation,
        );

        expect(await contextSnapshot(independent)).toEqual(independentContext);
      }, 20_000);

      it('rejects an incorrect recovery credential without mutation', async () => {
        const f = await fixture();

        const operation = await operationSnapshot(f);
        const context = await contextSnapshot(f);

        await expect(
          failureService().finalizeEmailLoginFailure({
            ...f.proof,
            recoveryCredential: '0'.repeat(64),
          }),
        ).rejects.toThrow();

        expect(await operationSnapshot(f)).toEqual(operation);
        expect(await contextSnapshot(f)).toEqual(context);
      });
    });

    describe('durable operation status reconciliation', () => {
      function statusService() {
        return new AuthOperationStatusService(
          prisma as unknown as PrismaService,
        );
      }

      it('reports a prepared operation without mutation', async () => {
        const f = await fixture();

        const before = await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.operationId },
        });

        const context = await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.contextId },
        });

        await expect(statusService().status(f.proof)).resolves.toEqual({
          outcome: 'PENDING',
          originalRevision: before.expectedContextRevision,
          contextRevision: context.revision,
        });

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: f.operationId },
          }),
        ).toEqual(before);

        expect(
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: f.contextId },
          }),
        ).toEqual(context);
      });

      it('reconciles a committed session using its original revision', async () => {
        const f = await acknowledgementFixture();

        await expect(statusService().status(f.f.proof)).resolves.toEqual({
          outcome: 'SESSION_COMMITTED',
          originalRevision: f.before.operation.expectedContextRevision,
          contextRevision: f.result.contextRevision,
        });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('reconciles a committed session using its current revision', async () => {
        const f = await acknowledgementFixture();

        await expect(statusService().status(f.proof)).resolves.toEqual({
          outcome: 'SESSION_COMMITTED',
          originalRevision: f.before.operation.expectedContextRevision,
          contextRevision: f.result.contextRevision,
        });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('reports acknowledged outcomes without issuing credentials', async () => {
        const f = await acknowledgementFixture();

        await f.acknowledge();

        const before = await f.assertAcknowledged();

        await expect(statusService().status(f.f.proof)).resolves.toEqual({
          outcome: 'ACKNOWLEDGED',
          originalRevision: f.before.operation.expectedContextRevision,
          contextRevision: f.result.contextRevision,
        });

        expect(await f.snapshot()).toEqual(before);
      });

      it('reports recovered outcomes without additional mutation', async () => {
        const f = await acknowledgementFixture();

        const recovery = new AuthLostResponseRecoveryService(
          prisma as unknown as PrismaService,
          new RefreshTokenService(),
        );

        const result = await recovery.recover(f.proof, null, null);

        const before = await f.snapshot();

        await expect(statusService().status(f.f.proof)).resolves.toEqual({
          outcome: 'RECOVERED',
          originalRevision: f.before.operation.expectedContextRevision,
          contextRevision: result.contextRevision,
        });

        expect(await f.snapshot()).toEqual(before);
      });

      it('rejects future context revisions', async () => {
        const f = await acknowledgementFixture();

        await expect(
          statusService().status({
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: f.result.contextRevision + 1n,
            },
          }),
        ).rejects.toMatchObject({ status: 409 });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('rejects invalid operation credentials', async () => {
        const f = await acknowledgementFixture();

        await expect(
          statusService().status({
            ...f.proof,
            recoveryCredential: new BrowserContextCredentialService().generate()
              .credential,
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('rejects invalid context credentials', async () => {
        const f = await acknowledgementFixture();

        await expect(
          statusService().status({
            ...f.proof,
            context: {
              ...f.proof.context,
              credential: new BrowserContextCredentialService().generate()
                .credential,
            },
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('rejects unrelated browser contexts', async () => {
        const first = await acknowledgementFixture();
        const second = await acknowledgementFixture();

        await expect(
          statusService().status({
            ...first.proof,
            context: second.proof.context,
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await first.snapshot()).toEqual(first.before);
        expect(await second.snapshot()).toEqual(second.before);
      });

      it('rejects substituted operation kinds', async () => {
        const f = await acknowledgementFixture();

        await expect(
          statusService().status({
            ...f.proof,
            expectedKind: 'GOOGLE_LOGIN',
          }),
        ).rejects.toMatchObject({ status: 401 });

        expect(await f.snapshot()).toEqual(f.before);
      });

      it('serializes concurrent read-only reconciliation', async () => {
        const f = await acknowledgementFixture();

        const results = await Promise.all([
          statusService().status(f.f.proof),
          statusService().status(f.proof),
          statusService().status(f.f.proof),
        ]);

        expect(results).toEqual(
          Array.from({ length: 3 }, () => ({
            outcome: 'SESSION_COMMITTED',
            originalRevision: f.before.operation.expectedContextRevision,
            contextRevision: f.result.contextRevision,
          })),
        );

        expect(await f.snapshot()).toEqual(f.before);
      }, 20_000);

      it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
        'reconciles committed rotation through %s',
        async (kind) => {
          const f = await refreshFixture(kind);

          const result = await f.rotate();

          await f.assertRotated(result);

          const before = await f.snapshot();

          await expect(statusService().status(f.proof)).resolves.toEqual({
            outcome: 'SESSION_COMMITTED',
            originalRevision: before.operation.expectedContextRevision,
            contextRevision: result.contextRevision,
          });

          expect(await f.snapshot()).toEqual(before);
        },
        20_000,
      );

      it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
        'reconciles durable replay revocation through %s',
        async (kind) => {
          const f = await replayFixture(kind);

          await expect(f.replay()).rejects.toMatchObject({ status: 401 });

          await f.assertRevoked();

          const before = await f.snapshot();

          await expect(statusService().status(f.proof)).resolves.toEqual({
            outcome: 'REPLAY_REVOKED',
            originalRevision: before.replayOperation.expectedContextRevision,
            contextRevision: before.context.revision,
          });

          expect(await f.snapshot()).toEqual(before);
        },
        20_000,
      );
    });

    describe('durable lost-response recovery', () => {
      function recoveryService(database = prisma as unknown as PrismaService) {
        return new AuthLostResponseRecoveryService(
          database,
          new RefreshTokenService(),
        );
      }

      async function recoveryFixture() {
        const f = await acknowledgementFixture();

        const service = recoveryService();

        const recover = (
          proof = f.proof,
          token: unknown = null,
          slot: unknown = null,
          target = service,
        ) => target.recover(proof, token, slot);

        async function assertUnchanged() {
          expect(await f.snapshot()).toEqual(f.before);
        }

        async function assertRecovered() {
          const after = await f.snapshot();

          expect(after.operation.status).toBe('RECOVERED');
          expect(after.operation.resolvedAt).toBeInstanceOf(Date);
          expect(after.operation.acknowledgedAt).toBeNull();

          expect(after.operation.userId).toBe(f.before.operation.userId);

          expect(after.operation.sessionId).toBe(f.before.operation.sessionId);

          expect(after.operation.committedAt).toEqual(
            f.before.operation.committedAt,
          );

          expect(after.operation.expiresAt).toEqual(
            f.before.operation.expiresAt,
          );

          expect(after.session.revokedAt).toBeInstanceOf(Date);

          expect(after.session.isContextAuthoritative).toBe(false);

          expect(after.session.id).toBe(f.before.session.id);

          expect(after.session.userId).toBe(f.before.session.userId);

          expect(after.session.refreshTokenHash).toBe(
            f.before.session.refreshTokenHash,
          );

          expect(after.session.refreshGeneration).toBe(
            f.before.session.refreshGeneration,
          );

          expect(after.session.refreshCookieSlot).toBe(
            f.before.session.refreshCookieSlot,
          );

          expect(after.session.expiresAt).toEqual(f.before.session.expiresAt);

          expect(after.context.revision).toBe(f.before.context.revision + 1n);

          expect(after.context.expiresAt).toEqual(f.before.context.expiresAt);

          return after;
        }

        return {
          f,
          recover,
          assertUnchanged,
          assertRecovered,
        };
      }

      it('revokes only the committed lost-response session', async () => {
        const r = await recoveryFixture();

        await expect(r.recover()).resolves.toEqual({
          outcome: 'RECOVERED',
          contextRevision: r.f.before.context.revision + 1n,
        });

        await r.assertRecovered();
      });

      it('requires acknowledgement for valid current credentials', async () => {
        const r = await recoveryFixture();

        await expect(
          r.recover(
            r.f.proof,
            r.f.result.refreshToken,
            r.f.result.refreshCookieSlot,
          ),
        ).resolves.toEqual({
          outcome: 'ACKNOWLEDGEMENT_REQUIRED',
          contextRevision: r.f.before.context.revision,
        });

        await r.assertUnchanged();
      });

      it('rejects an invalid refresh token without revocation', async () => {
        const r = await recoveryFixture();

        await expect(
          r.recover(
            r.f.proof,
            'invalid-refresh-token',
            r.f.result.refreshCookieSlot,
          ),
        ).rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      });

      it('rejects an invalid recovery credential', async () => {
        const r = await recoveryFixture();

        await expect(
          r.recover({
            ...r.f.proof,
            recoveryCredential: r.f.proof.context.credential,
          }),
        ).rejects.toMatchObject({ status: 401 });

        await r.assertUnchanged();
      });

      it('rejects stale context revisions', async () => {
        const r = await recoveryFixture();

        await expect(
          r.recover({
            ...r.f.proof,
            context: {
              ...r.f.proof.context,
              expectedRevision: r.f.before.context.revision - 1n,
            },
          }),
        ).rejects.toMatchObject({ status: 409 });

        await r.assertUnchanged();
      });

      it('preserves an acknowledged session', async () => {
        const r = await recoveryFixture();

        await r.f.acknowledge();

        const before = await r.f.snapshot();

        await expect(r.recover()).rejects.toMatchObject({ status: 409 });

        expect(await r.f.snapshot()).toEqual(before);
      });

      it('returns recovered outcomes idempotently', async () => {
        const r = await recoveryFixture();

        const result = await r.recover();

        const before = await r.assertRecovered();

        await expect(
          r.recover({
            ...r.f.proof,
            context: {
              ...r.f.proof.context,
              expectedRevision: result.contextRevision,
            },
          }),
        ).resolves.toEqual(result);

        expect(await r.f.snapshot()).toEqual(before);
      });

      it('permits only one concurrent recovery mutation', async () => {
        const r = await recoveryFixture();

        const results = await Promise.allSettled([r.recover(), r.recover()]);

        const successes = results.filter(
          (result) => result.status === 'fulfilled',
        );

        const failures = results.filter(
          (result) => result.status === 'rejected',
        );

        expect(successes).toHaveLength(1);
        expect(failures).toHaveLength(1);

        expect(failures[0]).toMatchObject({
          status: 'rejected',
          reason: { status: 409 },
        });

        await r.assertRecovered();
      });

      it('preserves an independently established session', async () => {
        const first = await recoveryFixture();
        const second = await recoveryFixture();

        await first.recover();

        await first.assertRecovered();
        await second.assertUnchanged();
      });

      it.each([1, 2, 3, 4])(
        'rolls back lost-response recovery after mutation %i',
        async (stage) => {
          const r = await recoveryFixture();

          let mutationCount = 0;
          let injected = false;

          const failingClient = {
            $transaction: async (
              callback: (tx: any) => Promise<unknown>,
              options: any,
            ) =>
              prisma.$transaction(async (tx) => {
                const wrapped = new Proxy(tx, {
                  get(target, property) {
                    if (property === '$queryRaw') {
                      return async (
                        strings: TemplateStringsArray,
                        ...values: unknown[]
                      ) => {
                        const sql = strings.join('?');

                        const result = await target.$queryRaw(
                          strings,
                          ...values,
                        );

                        if (
                          [
                            'UPDATE "AuthOperation"',
                            'UPDATE "AuthSession"',
                            'UPDATE "AuthBrowserContext"',
                          ].some((statement) => sql.includes(statement))
                        ) {
                          mutationCount++;

                          if (mutationCount === stage) {
                            injected = true;

                            throw new Error(
                              'Synthetic recovery mutation failure',
                            );
                          }
                        }

                        return result;
                      };
                    }

                    const value = Reflect.get(target, property, target);

                    return typeof value === 'function'
                      ? value.bind(target)
                      : value;
                  },
                });

                return callback(wrapped);
              }, options),
          };

          await expect(
            r.recover(
              r.f.proof,
              null,
              null,
              recoveryService(failingClient as unknown as PrismaService),
            ),
          ).rejects.toMatchObject({ status: 503 });

          expect(injected).toBe(true);
          expect(mutationCount).toBe(stage);

          await r.assertUnchanged();

          await expect(r.recover()).resolves.toEqual({
            outcome: 'RECOVERED',
            contextRevision: r.f.before.context.revision + 1n,
          });

          await r.assertRecovered();
        },
        20_000,
      );

      it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
        'recovers lost rotated credentials through %s',
        async (kind) => {
          const f = await refreshFixture(kind);

          const rotated = await f.rotate();

          await f.assertRotated(rotated);

          const before = await f.snapshot();

          const proof = {
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: rotated.contextRevision,
            },
          };

          const service = recoveryService();

          await expect(
            service.recover(
              proof,
              rotated.session.refreshToken,
              rotated.session.refreshCookieSlot,
            ),
          ).resolves.toEqual({
            outcome: 'ACKNOWLEDGEMENT_REQUIRED',
            contextRevision: before.context.revision,
          });

          expect(await f.snapshot()).toEqual(before);

          await expect(service.recover(proof, null, null)).resolves.toEqual({
            outcome: 'RECOVERED',
            contextRevision: before.context.revision + 1n,
          });

          const after = await f.snapshot();

          expect(after.operation.status).toBe('RECOVERED');
          expect(after.operation.resolvedAt).toBeInstanceOf(Date);
          expect(after.operation.refreshOutcome).toBe('REFRESH_ROTATED');

          expect(after.operation.expiresAt).toEqual(before.operation.expiresAt);

          expect(after.session).toEqual({
            ...before.session,
            revokedAt: after.session.revokedAt,
            updatedAt: after.session.updatedAt,
            isContextAuthoritative: false,
          });

          expect(after.session.revokedAt).toBeInstanceOf(Date);

          expect(after.history).toEqual(before.history);

          expect(after.context).toEqual({
            ...before.context,
            revision: before.context.revision + 1n,
            updatedAt: after.context.updatedAt,
          });
        },
        20_000,
      );

      it.each(['SESSION_REFRESH', 'SESSION_RESTORE'] as const)(
        'confirms existing replay revocation through %s',
        async (kind) => {
          const f = await replayFixture(kind);

          await expect(f.replay()).rejects.toMatchObject({ status: 401 });

          await f.assertRevoked();

          const before = await f.snapshot();

          const proof = {
            ...f.proof,
            context: {
              ...f.proof.context,
              expectedRevision: before.context.revision,
            },
          };

          const service = recoveryService();

          await expect(service.recover(proof, null, null)).resolves.toEqual({
            outcome: 'RECOVERED',
            contextRevision: before.context.revision,
          });

          const after = await f.snapshot();

          expect(after.replayOperation.status).toBe('RECOVERED');

          expect(after.replayOperation.resolvedAt).toBeInstanceOf(Date);

          expect(after.replayOperation.refreshOutcome).toBe(
            'REFRESH_REPLAY_REVOKED',
          );

          expect(after.session).toEqual(before.session);
          expect(after.context).toEqual(before.context);
          expect(after.history).toEqual(before.history);
          expect(after.operation).toEqual(before.operation);

          await expect(service.recover(proof, null, null)).resolves.toEqual({
            outcome: 'RECOVERED',
            contextRevision: before.context.revision,
          });

          expect(await f.snapshot()).toEqual(after);
        },
        20_000,
      );
    });
  },
);

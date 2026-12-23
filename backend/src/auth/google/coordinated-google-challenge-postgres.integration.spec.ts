import {
  CoordinatedGoogleSuccessorVerificationService,
} from './coordinated-google-successor-verification.service.js';

import {
  CoordinatedGoogleChallengePreflightService,
} from './coordinated-google-challenge-preflight.service.js';

import {
  getVerifiedGoogleIdentityDigest,
} from './google-credential-verification.service.js';

import {
  AuthLostResponseRecoveryService,
} from '../operation/auth-lost-response-recovery.service.js';

import {
  AuthSessionAcknowledgementService,
} from '../operation/auth-session-acknowledgement.service.js';

import {
  SessionCreationService,
} from '../session/session-creation.service.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

import {
  afterEach as cleanupAfterEach,
} from 'vitest';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  CoordinatedGoogleEnrollmentCompletionService,
} from './coordinated-google-enrollment-completion.service.js';

import {
  AuthOperationPersistenceService as CompletionOperationPersistence,
} from '../operation/auth-operation-persistence.service.js';

import { randomUUID } from 'node:crypto';
import 'reflect-metadata';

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
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  BrowserContextPersistenceService,
} from '../browser-context/browser-context-persistence.service.js';

import {
  AuthOperationPersistenceService,
} from '../operation/auth-operation-persistence.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  GoogleChallengeIssuanceService,
} from './google-challenge-issuance.service.js';


import {
  GoogleChallengeConsumptionService,
} from './google-challenge-consumption.service.js';

import {
  GoogleChallengePreflightService,
} from './google-challenge-preflight.service.js';

import {
  GoogleChallengeAcknowledgementService,
} from './google-challenge-acknowledgement.service.js';

import {
  CoordinatedGoogleChallengeConsumptionService,
} from './coordinated-google-challenge-consumption.service.js';

import {
  verifySyntheticGoogleIdentity,
} from './verified-google-identity.test-helper.js';


import {
  CoordinatedGoogleEnrollmentHandoffService,
} from './coordinated-google-enrollment-handoff.service.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

const TEST_SUBJECT = 'Checkpoint18-Google-Subject';

const EXPECTED_DATABASE =
  'cricket_auth_checkpoint18_e6f28ad1c8811b3b';

const EXPECTED_OID = 59882;

const enabled =
  process.env.CHECKPOINT18_POSTGRES_TEST === '1';

describe.skipIf(!enabled)(
  'Coordinated Google challenge PostgreSQL integration',
  () => {
    let prisma: PrismaClient;
    let contexts: BrowserContextPersistenceService;
    let operations: AuthOperationPersistenceService;
    let issuance: GoogleChallengeIssuanceService;

    let verifiedDatabase = false;

    const credentials =
      new BrowserContextCredentialService();

    const secrets =
      new GoogleChallengeSecretService();

    const contextIds: string[] = [];
    const operationIds: string[] = [];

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
        Array<{
          database: string;
          oid: number;
          timezone: string;
        }>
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
          timezone:
            process.env.CHECKPOINT18_EXPECTED_TIMEZONE,
        },
      ]);

      verifiedDatabase = true;

      const database =
        prisma as unknown as PrismaService;

      contexts = new BrowserContextPersistenceService(
        database,
        credentials,
      );

      operations = new AuthOperationPersistenceService(
        database,
        credentials,
      );

      issuance = new GoogleChallengeIssuanceService(
        database,
        secrets,
      );
    }, 20_000);


    cleanupAfterEach(async () => {
      if (!prisma || !verifiedDatabase) return;

      await prisma.$transaction(async (tx) => {
        const committedAccounts = await tx.authOperation.findMany({
          where: {
            contextId: { in: contextIds },
            kind: 'GOOGLE_ENROLLMENT',
            accountCommittedAt: { not: null },
            userId: { not: null },
          },
          select: { userId: true },
        });

        const accountIds = [
          ...new Set(
            committedAccounts.flatMap(
              account => account.userId ? [account.userId] : [],
            ),
          ),
        ];

        await tx.authOperation.updateMany({
          where: {
            contextId: { in: contextIds },
            sessionId: { not: null },
          },
          data: { sessionId: null },
        });

        await tx.authSession.deleteMany({
          where: {
            browserContextId: { in: contextIds },
            userId: { in: accountIds },
          },
        });

        await tx.authGoogleChallenge.deleteMany({
          where: {
            operationId: { in: operationIds },
          },
        });

        await tx.authGoogleEnrollment.deleteMany({
          where: {
            operation: {
              contextId: { in: contextIds },
            },
          },
        });

        await tx.authOperation.deleteMany({
          where: {
            contextId: { in: contextIds },
            status: 'HANDED_OFF',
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

        await tx.authIdentity.deleteMany({
          where: {
            userId: { in: accountIds },
          },
        });

        await tx.user.deleteMany({
          where: {
            id: { in: accountIds },
          },
        });
      });

      contextIds.length = 0;
      operationIds.length = 0;
    }, 20_000);

    afterAll(async () => {
      if (prisma) {
        await prisma.$disconnect();
      }
    }, 20_000);

    async function fixture(
      kind: 'GOOGLE_CHALLENGE' | 'GOOGLE_LOGIN' =
        'GOOGLE_CHALLENGE',
      confirmCredential = true,
    ) {
      const prepared = await contexts.prepare();

      contextIds.push(prepared.id);

      const confirmed = await contexts.confirm(
        prepared.cookieSlot,
        prepared.credential,
      );

      expect(confirmed.revision).toBe(1n);

      const contextProof = {
        cookieSlot: prepared.cookieSlot,
        credential: prepared.credential,
        expectedRevision: confirmed.revision,
      };

      const operation = await operations.prepare(
        contextProof,
        kind,
      );

      operationIds.push(operation.id);

      if (confirmCredential) {
        await operations.confirmCredential(
          contextProof,
          operation.recoveryCookieSlot,
          operation.recoveryCredential,
          kind,
        );
      }

      return {
        contextId: prepared.id,
        operationId: operation.id,
        contextExpiry: prepared.expiresAt,
        operationExpiry: operation.expiresAt,
        proof: {
          context: contextProof,
          recoveryCookieSlot:
            operation.recoveryCookieSlot,
          recoveryCredential:
            operation.recoveryCredential,
          expectedKind: kind,
        },
      };
    }

    type Fixture =
      Awaited<ReturnType<typeof fixture>>;

    async function assertRollback(f: Fixture) {
      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.operationId },
        });

      const context =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.contextId },
        });

      expect(operation.status).toBe('PREPARED');
      expect(operation.processingDeadlineAt).toBeNull();
      expect(operation.committedAt).toBeNull();
      expect(operation.userId).toBeNull();
      expect(operation.sessionId).toBeNull();

      expect(operation.expiresAt)
        .toEqual(f.operationExpiry);

      expect(context.status).toBe('ACTIVE');
      expect(context.revision).toBe(1n);
      expect(context.expiresAt).toEqual(f.contextExpiry);

      expect(
        await prisma.authGoogleChallenge.count({
          where: { operationId: f.operationId },
        }),
      ).toBe(0);
    }

    async function assertCommitted(
      f: Fixture,
      result: Awaited<
        ReturnType<
          GoogleChallengeIssuanceService['issueCoordinated']
        >
      >,
    ) {
      const challenge =
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { operationId: f.operationId },
        });

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.operationId },
        });

      const context =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.contextId },
        });

      expect(result.operationId).toBe(f.operationId);
      expect(result.cookieSlot).toMatch(/^[a-f0-9]{64}$/);

      expect(challenge.cookieSlot).toBe(result.cookieSlot);
      expect(challenge.operationId).toBe(f.operationId);

      expect(challenge.nonceHash)
        .toBe(secrets.hashNonce(result.nonce));

      expect(challenge.browserBindingHash)
        .toBe(secrets.hashBrowserBinding(result.browserBinding));

      expect(challenge.nonceHash).not.toBe(result.nonce);

      expect(challenge.browserBindingHash)
        .not.toBe(result.browserBinding);

      expect(result.nonce).not.toBe(result.browserBinding);

      expect(challenge.consumedAt).toBeNull();

      expect(
        challenge.expiresAt.getTime() -
        challenge.createdAt.getTime(),
      ).toBe(300_000);

      expect(result.expiresAt)
        .toBe(challenge.expiresAt.toISOString());

      expect(result.timing.remainingMs)
        .toBeGreaterThan(0);

      expect(result.timing.remainingMs)
        .toBeLessThanOrEqual(300_000);

      expect(operation.kind).toBe('GOOGLE_CHALLENGE');
      expect(operation.status).toBe('COMMITTED');
      expect(operation.contextId).toBe(f.contextId);
      expect(operation.committedAt).not.toBeNull();
      expect(operation.acknowledgedAt).toBeNull();
      expect(operation.userId).toBeNull();
      expect(operation.sessionId).toBeNull();

      expect(operation.expiresAt)
        .toEqual(f.operationExpiry);

      expect(context.status).toBe('ACTIVE');
      expect(context.revision).toBe(1n);
      expect(context.expiresAt).toEqual(f.contextExpiry);

      expect(Object.isFrozen(result)).toBe(true);

      expect(
        await prisma.authGoogleChallenge.count({
          where: { operationId: f.operationId },
        }),
      ).toBe(1);
    }


    it('rejects legacy preflight for a coordinated challenge', async () => {
      const f = await fixture();

      const result =
        await issuance.issueCoordinated(f.proof);

      const preflight =
        new GoogleChallengePreflightService(
          prisma as unknown as PrismaService,
          secrets,
        );

      await expect(
        preflight.validate(
          result.nonce,
          result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await assertCommitted(f, result);
    });

    it('rejects legacy consumption for a coordinated challenge', async () => {
      const f = await fixture();

      const result =
        await issuance.issueCoordinated(f.proof);

      const consumption =
        new GoogleChallengeConsumptionService(
          prisma as unknown as PrismaService,
          secrets,
        );

      await expect(
        consumption.consume(
          result.nonce,
          result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await assertCommitted(f, result);
    });

    it('preserves legacy challenge preflight and single-use consumption', async () => {
      const generated = secrets.generate();

      const preflight =
        new GoogleChallengePreflightService(
          prisma as unknown as PrismaService,
          secrets,
        );

      const consumption =
        new GoogleChallengeConsumptionService(
          prisma as unknown as PrismaService,
          secrets,
        );

      const clock = await prisma.$queryRaw<
        Array<{ now: Date }>
      >`
        SELECT
          (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const createdAt = clock[0].now;

      const challenge =
        await prisma.authGoogleChallenge.create({
          data: {
            nonceHash: generated.nonceHash,
            browserBindingHash:
              generated.browserBindingHash,
            createdAt,
            expiresAt: new Date(
              createdAt.getTime() + 300_000,
            ),
          },
        });

      try {
        expect(challenge.operationId).toBeNull();
        expect(challenge.cookieSlot).toBeNull();

        await expect(
          preflight.validate(
            generated.nonce,
            generated.browserBinding,
          ),
        ).resolves.toEqual({ valid: true });

        const before =
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: challenge.id },
          });

        expect(before.consumedAt).toBeNull();

        await expect(
          consumption.consume(
            generated.nonce,
            generated.browserBinding,
          ),
        ).resolves.toEqual({ consumed: true });

        const after =
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: challenge.id },
          });

        expect(after.consumedAt).not.toBeNull();

        expect(after.operationId).toBeNull();
        expect(after.cookieSlot).toBeNull();

        await expect(
          consumption.consume(
            generated.nonce,
            generated.browserBinding,
          ),
        ).rejects.toMatchObject({ status: 401 });

        await expect(
          preflight.validate(
            generated.nonce,
            generated.browserBinding,
          ),
        ).rejects.toMatchObject({ status: 401 });

      } finally {
        await prisma.authGoogleChallenge.deleteMany({
          where: { id: challenge.id },
        });
      }
    });


    async function acknowledgementFixture() {
      const f = await fixture();

      const result =
        await issuance.issueCoordinated(f.proof);

      const challenge =
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: {
            nonceHash: secrets.hashNonce(result.nonce),
          },
        });

      if (
        challenge.operationId === null ||
        challenge.cookieSlot === null
      ) {
        throw new Error(
          'Missing coordinated challenge binding.',
        );
      }

      const operationId = challenge.operationId;
      const cookieSlot = challenge.cookieSlot;

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: operationId },
        });

      if (operation.contextId === null) {
        throw new Error('Missing browser context.');
      }

      const contextId = operation.contextId;

      const context =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: contextId },
        });

      const service =
        new GoogleChallengeAcknowledgementService(
          prisma as unknown as PrismaService,
          secrets,
        );

      async function assertUnchanged() {
        const currentOperation =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operationId },
          });

        const currentChallenge =
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: challenge.id },
          });

        const currentContext =
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: contextId },
          });

        expect(currentOperation).toEqual(operation);
        expect(currentChallenge).toEqual(challenge);
        expect(currentContext).toEqual(context);
      }

      async function assertAcknowledged() {
        const currentOperation =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: operationId },
          });

        expect(currentOperation.status)
          .toBe('ACKNOWLEDGED');

        expect(currentOperation.acknowledgedAt)
          .toBeInstanceOf(Date);

        expect(currentOperation.committedAt)
          .toEqual(operation.committedAt);

        expect(currentOperation.userId).toBeNull();
        expect(currentOperation.sessionId).toBeNull();

        expect(currentOperation.expiresAt)
          .toEqual(operation.expiresAt);

        const currentChallenge =
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: challenge.id },
          });

        expect(currentChallenge).toEqual(challenge);
        expect(currentChallenge.consumedAt).toBeNull();

        const currentContext =
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: contextId },
          });

        expect(currentContext).toEqual(context);

        return currentOperation;
      }

      return {
        f,
        result,
        challenge,
        operation,
        operationId,
        cookieSlot,
        service,
        assertUnchanged,
        assertAcknowledged,
      };
    }

    it('acknowledges receipt without consuming the challenge', async () => {
      const a = await acknowledgementFixture();

      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).resolves.toEqual({ acknowledged: true });

      await a.assertAcknowledged();
    });

    it('acknowledges the same eligible challenge idempotently', async () => {
      const a = await acknowledgementFixture();

      await a.service.acknowledge(
        a.f.proof,
        a.cookieSlot,
        a.result.browserBinding,
      );

      const first = await a.assertAcknowledged();

      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).resolves.toEqual({ acknowledged: true });

      const second = await a.assertAcknowledged();

      expect(second).toEqual(first);
    });

    it('rejects incorrect challenge binding without mutation', async () => {
      const a = await acknowledgementFixture();

      const wrongBinding =
        secrets.generate().browserBinding;

      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          wrongBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await a.assertUnchanged();
    });

    it('rejects incorrect recovery credential without mutation', async () => {
      const a = await acknowledgementFixture();

      const wrongRecovery =
        secrets.generate().browserBinding;

      await expect(
        a.service.acknowledge(
          {
            ...a.f.proof,
            recoveryCredential: wrongRecovery,
          },
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await a.assertUnchanged();
    });

    it('rejects incorrect browser context credential', async () => {
      const a = await acknowledgementFixture();

      const wrongCredential =
        secrets.generate().browserBinding;

      await expect(
        a.service.acknowledge(
          {
            ...a.f.proof,
            context: {
              ...a.f.proof.context,
              credential: wrongCredential,
            },
          },
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await a.assertUnchanged();
    });

    it('rejects a stale context revision without mutation', async () => {
      const a = await acknowledgementFixture();

      await expect(
        a.service.acknowledge(
          {
            ...a.f.proof,
            context: {
              ...a.f.proof.context,
              expectedRevision: 0n,
            },
          },
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 409 });

      await a.assertUnchanged();
    });

    it('rejects acknowledgement of an expired challenge', async () => {
      const a = await acknowledgementFixture();

      const clock = await prisma.$queryRaw<
        Array<{ now: Date }>
      >`
        SELECT
          (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const now = clock[0].now.getTime();

      const expired =
        await prisma.authGoogleChallenge.update({
          where: { id: a.challenge.id },
          data: {
            createdAt: new Date(now - 600_000),
            expiresAt: new Date(now - 300_000),
          },
        });

      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 409 });

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: a.operationId },
        });

      expect(operation).toEqual(a.operation);

      const challenge =
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: a.challenge.id },
        });

      expect(challenge).toEqual(expired);
      expect(challenge.consumedAt).toBeNull();
    });

    it('serializes concurrent acknowledgement requests', async () => {
      const a = await acknowledgementFixture();

      const acknowledge = () =>
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        );

      const results = await Promise.all([
        acknowledge(),
        acknowledge(),
      ]);

      expect(results).toEqual([
        { acknowledged: true },
        { acknowledged: true },
      ]);

      await a.assertAcknowledged();
    });


    it('rejects acknowledgement from an unrelated valid context', async () => {
      const a = await acknowledgementFixture();
      const unrelated = await acknowledgementFixture();

      await expect(
        a.service.acknowledge(
          {
            ...a.f.proof,
            context: unrelated.f.proof.context,
          },
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await a.assertUnchanged();
      await unrelated.assertUnchanged();
    });

    it('rejects acknowledgement of an already consumed challenge', async () => {
      const a = await acknowledgementFixture();

      const clock = await prisma.$queryRaw<
        Array<{ now: Date }>
      >`
        SELECT
          (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const consumed =
        await prisma.authGoogleChallenge.update({
          where: { id: a.challenge.id },
          data: {
            consumedAt: clock[0].now,
          },
        });

      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 409 });

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: a.operationId },
        });

      expect(operation).toEqual(a.operation);

      const challenge =
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: a.challenge.id },
        });

      expect(challenge).toEqual(consumed);
      expect(challenge.consumedAt).not.toBeNull();
    });

    it('rolls back acknowledgement after an injected update failure', async () => {
      const a = await acknowledgementFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authOperation: {
            async updateMany({ args, query }) {
              const result = await query(args);

              if (
                args.data.status === 'ACKNOWLEDGED' &&
                result.count === 1
              ) {
                injected = true;

                throw new Error(
                  'Synthetic acknowledgement rollback failure',
                );
              }

              return result;
            },
          },
        },
      });

      const failingService =
        new GoogleChallengeAcknowledgementService(
          failingClient as unknown as PrismaService,
          secrets,
        );

      await expect(
        failingService.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await a.assertUnchanged();

      // Re-execute only after confirming rollback.
      await expect(
        a.service.acknowledge(
          a.f.proof,
          a.cookieSlot,
          a.result.browserBinding,
        ),
      ).resolves.toEqual({ acknowledged: true });

      await a.assertAcknowledged();
    });

    async function consumptionFixture() {
      const a = await acknowledgementFixture();

      await a.service.acknowledge(
        a.f.proof,
        a.cookieSlot,
        a.result.browserBinding,
      );

      const context = a.f.proof.context;

      const login = await operations.prepare(
        context,
        'GOOGLE_LOGIN',
      );

      operationIds.push(login.id);

      await operations.confirmCredential(
        context,
        login.recoveryCookieSlot,
        login.recoveryCredential,
        'GOOGLE_LOGIN',
      );

      const proof = {
        context,
        recoveryCookieSlot: login.recoveryCookieSlot,
        recoveryCredential: login.recoveryCredential,
        expectedKind: 'GOOGLE_LOGIN',
      };

      const service =
        new CoordinatedGoogleChallengeConsumptionService(
          prisma as unknown as PrismaService,
          secrets,
        );

      const beforeOperation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: login.id },
        });

      const beforeContext =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: a.f.contextId },
        });

      const identity = await verifySyntheticGoogleIdentity(
        a.result.nonce,
        TEST_SUBJECT,
      );

      const execute = () => service.consume(
        a.result.nonce,
        a.result.browserBinding,
        a.cookieSlot,
        proof,
        identity,
      );

      async function assertUnconsumed() {
        expect(
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: a.challenge.id },
          }),
        ).toEqual(a.challenge);

        expect(
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: login.id },
          }),
        ).toEqual(beforeOperation);
      }

      async function assertConsumed() {
        const row =
          await prisma.authGoogleChallenge.findUniqueOrThrow({
            where: { id: a.challenge.id },
          });

        expect(row.consumptionOperationId).toBe(login.id);
        expect(row.consumptionGoogleSubject).toBe(TEST_SUBJECT);
        expect(row.consumptionIdentityDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(row.consumptionIdentityDigest).toBe(
          getVerifiedGoogleIdentityDigest(identity, a.result.nonce),
        );
        expect(row.consumedAt).toBeInstanceOf(Date);
        expect(row.operationId).toBe(a.operationId);

        expect(row.consumedAt!.getTime())
          .toBeLessThan(row.expiresAt.getTime());

        const op =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: login.id },
          });

        expect(op.status).toBe('PREPARED');
        expect(op.processingDeadlineAt).toBeNull();
        expect(op.userId).toBeNull();
        expect(op.sessionId).toBeNull();
        expect(op.committedAt).toBeNull();

        expect(op.credentialConfirmedAt)
          .toEqual(beforeOperation.credentialConfirmedAt);

        expect(op.expiresAt)
          .toEqual(beforeOperation.expiresAt);

        expect(
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: a.f.contextId },
          }),
        ).toEqual(beforeContext);

        return row;
      }

      return {
        a, login, proof, service, execute, identity,
        assertConsumed, assertUnconsumed,
      };
    }


    async function handoffFixture() {
      const f = await consumptionFixture();

      await f.execute();

      const challenge = await f.assertConsumed();

      const login = await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.login.id },
      });

      const context = await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: f.a.f.contextId },
      });

      const enrollmentSecrets = new GoogleEnrollmentSecretService();

      const service = new CoordinatedGoogleEnrollmentHandoffService(
        prisma as unknown as PrismaService,
        enrollmentSecrets,
      );

      const execute = () => service.handoff(
        f.a.result.nonce,
        f.identity,
        f.proof,
      );

      async function assertUnchanged() {
        expect(await prisma.authOperation.findUniqueOrThrow({
          where: { id: login.id },
        })).toEqual(login);

        expect(await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: challenge.id },
        })).toEqual(challenge);

        expect(await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: context.id },
        })).toEqual(context);

        expect(await prisma.authOperation.count({
          where: {
            contextId: context.id,
            kind: 'GOOGLE_ENROLLMENT',
          },
        })).toBe(0);
      }

      async function assertHandoff(
        result: Awaited<ReturnType<typeof execute>>,
      ) {
        const predecessor =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: login.id },
          });

        const successor =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: result.operationId },
          });

        const enrollment =
          await prisma.authGoogleEnrollment.findUniqueOrThrow({
            where: { operationId: successor.id },
          });

        expect(predecessor.status).toBe('HANDED_OFF');
        expect(predecessor.successorOperationId).toBe(successor.id);
        expect(predecessor.resolvedAt).toBeInstanceOf(Date);
        expect(predecessor.processingDeadlineAt).toBeNull();
        expect(predecessor.userId).toBeNull();
        expect(predecessor.sessionId).toBeNull();
        expect(predecessor.committedAt).toBeNull();
        expect(predecessor.expiresAt).toEqual(login.expiresAt);

        expect(successor.kind).toBe('GOOGLE_ENROLLMENT');
        expect(successor.status).toBe('PREPARED');
        expect(successor.contextId).toBe(context.id);
        expect(successor.expectedContextRevision).toBe(context.revision);
        expect(successor.credentialConfirmedAt).toBeNull();
        expect(successor.recoveryCookieSlot).toBe(result.recoveryCookieSlot);
        expect(successor.recoveryTokenHash).not.toBe(result.recoveryCredential);

        expect(credentials.matchesCredential(
          result.recoveryCredential,
          successor.recoveryTokenHash,
        )).toBe(true);

        expect(successor.expiresAt).toEqual(result.operationExpiresAt);

        expect(
          successor.expiresAt.getTime() -
          successor.createdAt.getTime(),
        ).toBe(86_400_000);

        expect(enrollment.subject).toBe(f.identity.subject);
        expect(enrollment.email).toBe(f.identity.email);
        expect(enrollment.fullName).toBe(f.identity.fullName);
        expect(enrollment.emailOwnership).toBe(f.identity.emailOwnership);
        expect(enrollment.cookieSlot).toBe(result.enrollmentCookieSlot);
        expect(enrollment.consumedAt).toBeNull();
        expect(enrollment.tokenHash).not.toBe(result.token);

        expect(enrollment.tokenHash).toBe(
          enrollmentSecrets.hashToken(result.token),
        );

        expect(enrollment.browserBindingHash).toBe(
          enrollmentSecrets.hashBrowserBinding(
            result.browserBinding,
          ),
        );

        expect(enrollment.tokenHash).not.toBe(
          enrollment.browserBindingHash,
        );

        expect(result.token).not.toBe(result.browserBinding);

        expect(enrollment.browserBindingHash).not.toBe(result.browserBinding);
        expect(enrollment.expiresAt).toEqual(result.enrollmentExpiresAt);

        expect(
          enrollment.expiresAt.getTime() -
          enrollment.createdAt.getTime(),
        ).toBe(300_000);

        expect(await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: challenge.id },
        })).toEqual(challenge);

        expect(await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: context.id },
        })).toEqual(context);

        expect(await prisma.authOperation.count({
          where: {
            contextId: context.id,
            kind: 'GOOGLE_ENROLLMENT',
          },
        })).toBe(1);

        expect(Object.isFrozen(result)).toBe(true);

        return { predecessor, successor, enrollment };
      }

      return {
        f, service, execute, assertUnchanged, assertHandoff,
        enrollmentSecrets,
      };
    }


    async function successorVerificationFixture() {
      const h = await handoffFixture();
      const issued = await h.execute();
      const before = await h.assertHandoff(issued);

      const predecessor: OperationFenceProof = h.f.proof;

      const successor: OperationFenceProof = {
        context: predecessor.context,
        recoveryCookieSlot: issued.recoveryCookieSlot,
        recoveryCredential: issued.recoveryCredential,
        expectedKind: 'GOOGLE_ENROLLMENT',
      };

      const service =
        new CoordinatedGoogleSuccessorVerificationService(
          prisma as unknown as PrismaService,
        );

      const execute = (
        first = predecessor,
        second = successor,
      ) => service.verify(first, second);

      const expected = {
        verified: true,
        predecessorOperationId: before.predecessor.id,
        successorOperationId: before.successor.id,
        contextRevision: before.successor.expectedContextRevision,
        operationExpiresAt: issued.operationExpiresAt,
        enrollmentExpiresAt: issued.enrollmentExpiresAt,
        enrollmentSlot: issued.enrollmentCookieSlot,
      };

      async function assertUnchanged() {
        expect(await h.assertHandoff(issued)).toEqual(before);
        expect(await prisma.user.count()).toBe(0);
        expect(await prisma.authIdentity.count()).toBe(0);
        expect(await prisma.authSession.count()).toBe(0);
        expect(await prisma.authRefreshTokenHistory.count()).toBe(0);
      }

      return {
        h, issued, before, predecessor, successor,
        service, execute, expected, assertUnchanged,
      };
    }

    it('verifies the exact Google enrollment successor without mutation', async () => {
      const f = await successorVerificationFixture();
      const result = await f.execute();

      expect(result).toEqual(f.expected);
      expect(Object.isFrozen(result)).toBe(true);
      await f.assertUnchanged();
    });

    it('repeats successor verification without extending any lifetime', async () => {
      const f = await successorVerificationFixture();

      for (let i = 0; i < 3; i++) {
        await expect(f.execute()).resolves.toEqual(f.expected);
        await f.assertUnchanged();
      }
    });

    it('serializes concurrent read-only successor verification', async () => {
      const f = await successorVerificationFixture();

      expect(await Promise.all([
        f.execute(),
        f.execute(),
        f.execute(),
      ])).toEqual([
        f.expected,
        f.expected,
        f.expected,
      ]);

      await f.assertUnchanged();
    }, 20_000);

    it.each(['predecessor', 'successor'] as const)(
      'rejects incorrect %s recovery credentials',
      async target => {
        const f = await successorVerificationFixture();
        const wrong = credentials.generate().credential;

        const first = target === 'predecessor'
          ? { ...f.predecessor, recoveryCredential: wrong }
          : f.predecessor;

        const second = target === 'successor'
          ? { ...f.successor, recoveryCredential: wrong }
          : f.successor;

        await expect(f.execute(first, second))
          .rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      },
    );

    it('rejects identical predecessor and successor proofs', async () => {
      const f = await successorVerificationFixture();

      await expect(f.execute(
        f.predecessor,
        f.predecessor,
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects an unrelated valid successor', async () => {
      const f = await successorVerificationFixture();
      const other = await successorVerificationFixture();

      await expect(f.execute(
        f.predecessor,
        other.successor,
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
      await other.assertUnchanged();
    });

    it('rejects an unrelated successor with substituted context proof', async () => {
      const f = await successorVerificationFixture();
      const other = await successorVerificationFixture();

      await expect(f.execute(
        f.predecessor,
        {
          ...other.successor,
          context: f.predecessor.context,
        },
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
      await other.assertUnchanged();
    });

    it('rejects incorrect browser context credentials for both proofs', async () => {
      const f = await successorVerificationFixture();

      const context = {
        ...f.predecessor.context,
        credential: credentials.generate().credential,
      };

      await expect(f.execute(
        { ...f.predecessor, context },
        { ...f.successor, context },
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects inconsistent requested context revisions', async () => {
      const f = await successorVerificationFixture();

      await expect(f.execute(
        f.predecessor,
        {
          ...f.successor,
          context: {
            ...f.successor.context,
            expectedRevision: 2n,
          },
        },
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects a future context revision without mutation', async () => {
      const f = await successorVerificationFixture();

      const context = {
        ...f.predecessor.context,
        expectedRevision: 2n,
      };

      await expect(f.execute(
        { ...f.predecessor, context },
        { ...f.successor, context },
      )).rejects.toMatchObject({ status: 409 });

      await f.assertUnchanged();
    });

    it('rejects successor verification after enrollment expiry', async () => {
      const f = await successorVerificationFixture();
      const now = Date.now();

      const enrollment =
        await prisma.authGoogleEnrollment.update({
          where: { operationId: f.issued.operationId },
          data: {
            createdAt: new Date(now - 301_000),
            expiresAt: new Date(now - 1_000),
          },
        });

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
        where: { operationId: f.issued.operationId },
      })).toEqual(enrollment);

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.before.predecessor.id },
      })).toEqual(f.before.predecessor);

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.before.successor.id },
      })).toEqual(f.before.successor);

      expect(await prisma.user.count()).toBe(0);
      expect(await prisma.authSession.count()).toBe(0);
    });

    it('rejects successor verification after database context revision advances', async () => {
      const f = await successorVerificationFixture();

      const context = await prisma.authBrowserContext.update({
        where: { id: f.before.successor.contextId! },
        data: { revision: { increment: 1n } },
      });

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      const currentProof = {
        ...f.predecessor.context,
        expectedRevision: context.revision,
      };

      await expect(f.execute(
        { ...f.predecessor, context: currentProof },
        { ...f.successor, context: currentProof },
      )).rejects.toMatchObject({ status: 409 });

      expect(await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: context.id },
      })).toEqual(context);

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.before.predecessor.id },
      })).toEqual(f.before.predecessor);

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.before.successor.id },
      })).toEqual(f.before.successor);

      expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
        where: { operationId: f.issued.operationId },
      })).toEqual(f.before.enrollment);

      expect(await prisma.user.count()).toBe(0);
      expect(await prisma.authSession.count()).toBe(0);
    });

    it('rejects successor verification after account commitment without affecting the account', async () => {
      const f = await accountCompletionFixture();

      const service =
        new CoordinatedGoogleSuccessorVerificationService(
          prisma as unknown as PrismaService,
        );

      const result = await f.execute();
      const before = await f.assertCommitted(result);

      await expect(service.verify(
        f.h.f.proof,
        f.proof,
      )).rejects.toMatchObject({ status: 409 });

      expect(await f.assertCommitted(result)).toEqual(before);
    });

    async function accountCompletionFixture() {
      const h = await handoffFixture();
      const issued = await h.execute();

      const before = await h.assertHandoff(issued);

      const proof: OperationFenceProof = {
        context: h.f.proof.context,
        recoveryCookieSlot: issued.recoveryCookieSlot,
        recoveryCredential: issued.recoveryCredential,
        expectedKind: 'GOOGLE_ENROLLMENT',
      };

      const persistence = new CompletionOperationPersistence(
        prisma as unknown as PrismaService,
        credentials,
      );

      await persistence.confirmCredential(
        proof.context,
        proof.recoveryCookieSlot,
        proof.recoveryCredential,
        proof.expectedKind,
      );

      const service =
        new CoordinatedGoogleEnrollmentCompletionService(
          prisma as unknown as PrismaService,
          h.enrollmentSecrets,
        );

      const username =
        'cp18_' + randomUUID().replace(/-/g, '').slice(0, 12);

      const execute = (
        overrides: {
          token?: string;
          browserBinding?: string;
          cookieSlot?: string;
          proof?: OperationFenceProof;
        } = {},
        target = service,
      ) => target.complete(
        overrides.token ?? issued.token,
        overrides.browserBinding ?? issued.browserBinding,
        'Checkpoint Enrollment',
        username,
        overrides.cookieSlot ?? issued.enrollmentCookieSlot,
        overrides.proof ?? proof,
      );

      const contextBefore =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: h.f.a.f.contextId },
        });

      const prepared =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: issued.operationId },
        });

      async function assertNotCommitted() {
        expect(await prisma.authOperation.findUniqueOrThrow({
          where: { id: issued.operationId },
        })).toEqual(prepared);

        expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
          where: { operationId: issued.operationId },
        })).toEqual(before.enrollment);

        expect(await prisma.user.count({
          where: { usernameNormalized: username },
        })).toBe(0);

        expect(await prisma.authIdentity.count({
          where: {
            provider: 'GOOGLE',
            providerUserId: h.f.identity.subject,
          },
        })).toBe(0);
      }

      async function assertCommitted(
        result: Awaited<ReturnType<typeof execute>>,
      ) {
        const operation =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: issued.operationId },
          });

        const enrollment =
          await prisma.authGoogleEnrollment.findUniqueOrThrow({
            where: { operationId: issued.operationId },
          });

        expect(operation.status).toBe('ACCOUNT_COMMITTED');
        expect(operation.userId).toBe(result.account.id);
        expect(operation.accountCommittedAt).toBeInstanceOf(Date);
        expect(operation.processingDeadlineAt).toBeNull();
        expect(operation.sessionId).toBeNull();
        expect(operation.committedAt).toBeNull();
        expect(operation.acknowledgedAt).toBeNull();
        expect(operation.expiresAt).toEqual(prepared.expiresAt);

        expect(enrollment.consumedAt).toBeInstanceOf(Date);

        expect(enrollment.consumedAt!.getTime())
          .toBeLessThan(enrollment.expiresAt.getTime());

        expect(operation.accountCommittedAt!.getTime())
          .toBeGreaterThanOrEqual(
            enrollment.consumedAt!.getTime(),
          );

        const user = await prisma.user.findUniqueOrThrow({
          where: { id: result.account.id },
        });

        expect(user.email).toBe(h.f.identity.email);
        expect(user.username).toBe(username);
        expect(user.passwordHash).toBeNull();

        expect(user.emailVerifiedAt !== null).toBe(
          h.f.identity.emailOwnership === 'GOOGLE_AUTHORITATIVE',
        );

        expect(await prisma.authIdentity.count({
          where: {
            userId: user.id,
            provider: 'GOOGLE',
            providerUserId: h.f.identity.subject,
          },
        })).toBe(1);

        expect(result.verifiedGoogleSubject)
          .toBe(h.f.identity.subject);

        expect(await prisma.authSession.count({
          where: { userId: user.id },
        })).toBe(0);

        expect(await prisma.authOperation.findUniqueOrThrow({
          where: { id: before.predecessor.id },
        })).toEqual(before.predecessor);

        expect(await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: prepared.contextId! },
        })).toEqual(contextBefore);

        return { operation, enrollment, user };
      }

      return {
        h, issued, proof, execute,
        assertNotCommitted, assertCommitted,
      };
    }



    it('acknowledges a completed Google enrollment session', async () => {
      const f = await enrollmentSessionFixture();
      const result = await f.execute();

      const before = await f.assertSession(result);

      const service = new AuthSessionAcknowledgementService(
        prisma as unknown as PrismaService,
        new RefreshTokenService(),
      );

      const proof = {
        ...f.f.proof,
        context: {
          ...f.f.proof.context,
          expectedRevision: result.contextRevision,
        },
      };

      const acknowledge = () => service.acknowledge(
        proof,
        result.refreshToken,
        result.refreshCookieSlot,
      );

      await expect(acknowledge()).resolves.toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: before.operation.id },
        });

      expect(operation.status).toBe('ACKNOWLEDGED');
      expect(operation.acknowledgedAt).toBeInstanceOf(Date);

      expect(operation).toEqual({
        ...before.operation,
        status: 'ACKNOWLEDGED',
        acknowledgedAt: operation.acknowledgedAt,
        updatedAt: operation.updatedAt,
      });

      expect(await prisma.authSession.findUniqueOrThrow({
        where: { id: before.session.id },
      })).toEqual(before.session);

      expect(await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: before.context.id },
      })).toEqual(before.context);

      await expect(acknowledge()).resolves.toEqual({
        acknowledged: true,
        outcome: 'SESSION',
      });

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: operation.id },
      })).toEqual(operation);
    });


    it('recovers committed enrollment without losing account', async () => {
      const f = await enrollmentSessionFixture();

      const service = new AuthLostResponseRecoveryService(
        prisma as unknown as PrismaService,
        new RefreshTokenService(),
      );

      await expect(
        service.recover(f.f.proof, null, null),
      ).resolves.toEqual({
        outcome: 'CONTINUE_ENROLLMENT',
        contextRevision: f.f.proof.context.expectedRevision,
      });

      await f.assertUnchanged();

      const result = await f.execute();

      await f.assertSession(result);
    }, 20_000);

    it('rejects invalid enrollment recovery credentials', async () => {
      const f = await enrollmentSessionFixture();

      const service = new AuthLostResponseRecoveryService(
        prisma as unknown as PrismaService,
        new RefreshTokenService(),
      );

      await expect(
        service.recover({
          ...f.f.proof,
          recoveryCredential: credentials.generate().credential,
        }, null, null),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    }, 20_000);

    it('recovers lost enrollment session while preserving account', async () => {
      const f = await enrollmentSessionFixture();
      const result = await f.execute();
      const before = await f.assertSession(result);

      const service = new AuthLostResponseRecoveryService(
        prisma as unknown as PrismaService,
        new RefreshTokenService(),
      );

      const proof = {
        ...f.f.proof,
        context: {
          ...f.f.proof.context,
          expectedRevision: result.contextRevision,
        },
      };

      const identitiesBefore = await prisma.authIdentity.findMany({
        where: { userId: f.account.account.id },
      });

      await expect(
        service.recover(
          proof,
          result.refreshToken,
          result.refreshCookieSlot,
        ),
      ).resolves.toEqual({
        outcome: 'ACKNOWLEDGEMENT_REQUIRED',
        contextRevision: before.context.revision,
      });

      await f.assertSession(result);

      await expect(
        service.recover(proof, null, null),
      ).resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: before.context.revision + 1n,
      });

      const operation =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: before.operation.id },
        });

      expect(operation.status).toBe('RECOVERED');
      expect(operation.resolvedAt).toBeInstanceOf(Date);
      expect(operation.accountCommittedAt)
        .toEqual(before.operation.accountCommittedAt);
      expect(operation.expiresAt)
        .toEqual(before.operation.expiresAt);

      const session =
        await prisma.authSession.findUniqueOrThrow({
          where: { id: before.session.id },
        });

      expect(session.revokedAt).toBeInstanceOf(Date);

      expect(session).toEqual({
        ...before.session,
        revokedAt: session.revokedAt,
        updatedAt: session.updatedAt,
        isContextAuthoritative: false,
      });

      const context =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: before.context.id },
        });

      expect(context).toEqual({
        ...before.context,
        revision: before.context.revision + 1n,
        updatedAt: context.updatedAt,
      });

      expect(await prisma.user.findUniqueOrThrow({
        where: { id: f.account.account.id },
      })).toEqual(f.before.user);

      expect(await prisma.authIdentity.findMany({
        where: { userId: f.account.account.id },
      })).toEqual(identitiesBefore);

      expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
        where: { operationId: operation.id },
      })).toEqual(f.before.enrollment);

      expect(await prisma.authSession.count({
        where: { userId: f.account.account.id },
      })).toBe(1);

      const retryProof = {
        ...proof,
        context: {
          ...proof.context,
          expectedRevision: context.revision,
        },
      };

      await expect(
        service.recover(retryProof, null, null),
      ).resolves.toEqual({
        outcome: 'RECOVERED',
        contextRevision: context.revision,
      });

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: operation.id },
      })).toEqual(operation);

      expect(await prisma.authSession.findUniqueOrThrow({
        where: { id: session.id },
      })).toEqual(session);

      expect(await prisma.authBrowserContext.findUniqueOrThrow({
        where: { id: context.id },
      })).toEqual(context);
    }, 20_000);

    async function enrollmentSessionFixture() {
      const f = await accountCompletionFixture();

      const account = await f.execute();
      const before = await f.assertCommitted(account);

      const contextBefore =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: before.operation.contextId! },
        });

      function createService(
        database = prisma as unknown as PrismaService,
      ) {
        return new SessionCreationService(
          database,
          new RefreshTokenService(),
          {
            refreshTokenTtlSeconds: 2_592_000,
          } as ConstructorParameters<
            typeof SessionCreationService
          >[2],
        );
      }

      const service = createService();

      const execute = (
        proof = f.proof,
        target = service,
      ) => target.createCoordinatedGoogleEnrollmentSession(
        proof,
      );

      async function assertUnchanged() {
        expect(await f.assertCommitted(account))
          .toEqual(before);
      }

      async function assertSession(
        result: Awaited<ReturnType<typeof execute>>,
      ) {
        const operation =
          await prisma.authOperation.findUniqueOrThrow({
            where: { id: f.issued.operationId },
          });

        expect(operation.status).toBe('COMMITTED');
        expect(operation.userId).toBe(account.account.id);
        expect(operation.accountCommittedAt)
          .toEqual(before.operation.accountCommittedAt);
        expect(operation.expiresAt)
          .toEqual(before.operation.expiresAt);
        expect(operation.committedAt).toBeInstanceOf(Date);
        expect(operation.processingDeadlineAt).toBeNull();
        expect(operation.acknowledgedAt).toBeNull();

        const session =
          await prisma.authSession.findUniqueOrThrow({
            where: { id: operation.sessionId! },
          });

        expect(session.userId).toBe(account.account.id);
        expect(session.creationOperationId)
          .toBe(operation.id);
        expect(session.browserContextId)
          .toBe(operation.contextId);
        expect(session.isContextAuthoritative).toBe(true);
        expect(session.refreshGeneration).toBe(0n);
        expect(session.revokedAt).toBeNull();

        expect(
          session.expiresAt.getTime() -
          session.createdAt.getTime(),
        ).toBe(2_592_000_000);

        const context =
          await prisma.authBrowserContext.findUniqueOrThrow({
            where: { id: operation.contextId! },
          });

        expect(context.revision)
          .toBe(contextBefore.revision + 1n);
        expect(context.expiresAt).toEqual(session.expiresAt);
        expect(result.contextRevision).toBe(context.revision);

        expect(await prisma.authSession.count({
          where: { userId: account.account.id },
        })).toBe(1);

        expect(await prisma.user.findUniqueOrThrow({
          where: { id: account.account.id },
        })).toEqual(before.user);

        expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
          where: { operationId: operation.id },
        })).toEqual(before.enrollment);

        return { operation, session, context };
      }

      return {
        f, account, before, execute,
        createService, assertUnchanged, assertSession,
      };
    }


    it('rejects enrollment continuation with unrelated browser credentials', async () => {
      const f = await enrollmentSessionFixture();
      const generated = credentials.generate();

      await expect(f.execute({
        ...f.f.proof,
        context: {
          ...f.f.proof.context,
          cookieSlot: generated.cookieSlot,
          credential: generated.credential,
        },
      })).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rejects enrollment continuation with stale context revision', async () => {
      const f = await enrollmentSessionFixture();

      const revision = f.f.proof.context.expectedRevision;

      if (typeof revision !== 'bigint') {
        throw new Error('Unexpected fixture revision type');
      }

      await expect(f.execute({
        ...f.f.proof,
        context: {
          ...f.f.proof.context,
          expectedRevision:
            revision + 1n,
        },
      })).rejects.toMatchObject({
        status: expect.any(Number),
      });

      await f.assertUnchanged();
    });

    it('rejects enrollment continuation for another operation purpose', async () => {
      const f = await enrollmentSessionFixture();

      await expect(f.execute({
        ...f.f.proof,
        expectedKind: 'GOOGLE_LOGIN',
      })).rejects.toMatchObject({ status: 401 });

      await f.assertUnchanged();
    });

    it('rolls back after operation commitment failure', async () => {
      const f = await enrollmentSessionFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authOperation: {
            async updateMany({ args, query }) {
              const result = await query(args);

              if (args.data.status === 'COMMITTED') {
                injected = true;
                throw new Error(
                  'Synthetic operation commitment failure',
                );
              }

              return result;
            },
          },
        },
      });

      await expect(f.execute(
        f.f.proof,
        f.createService(
          failingClient as unknown as PrismaService,
        ),
      )).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await f.assertUnchanged();
      await f.assertSession(await f.execute());
    });

    it('rolls back after context revision advancement failure', async () => {
      const f = await enrollmentSessionFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authBrowserContext: {
            async updateMany({ args, query }) {
              await query(args);

              injected = true;

              throw new Error(
                'Synthetic context commitment failure',
              );
            },
          },
        },
      });

      await expect(f.execute(
        f.f.proof,
        f.createService(
          failingClient as unknown as PrismaService,
        ),
      )).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await f.assertUnchanged();
      await f.assertSession(await f.execute());
    });

    it('commits enrollment session and advances context revision', async () => {
      const f = await enrollmentSessionFixture();

      await f.assertSession(await f.execute());
    });

    it('rejects enrollment session replay without duplication', async () => {
      const f = await enrollmentSessionFixture();
      const result = await f.execute();
      const before = await f.assertSession(result);

      await expect(f.execute()).rejects.toMatchObject({
        status: expect.any(Number),
      });

      expect(await f.assertSession(result)).toEqual(before);
    });

    it.each([
      'recoveryCredential',
      'recoveryCookieSlot',
    ] as const)(
      'rejects incorrect enrollment session %s',
      async field => {
        const f = await enrollmentSessionFixture();
        const generated = credentials.generate();

        await expect(f.execute({
          ...f.f.proof,
          [field]: field === 'recoveryCookieSlot'
            ? generated.cookieSlot
            : generated.credential,
        })).rejects.toMatchObject({ status: 401 });

        await f.assertUnchanged();
      },
    );

    it('creates exactly one concurrent enrollment session', async () => {
      const f = await enrollmentSessionFixture();

      const results = await Promise.allSettled([
        f.execute(),
        f.execute(),
      ]);

      const successes = results.filter(
        r => r.status === 'fulfilled',
      );

      const failures = results.filter(
        r => r.status === 'rejected',
      );

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      await f.assertSession(successes[0].value);
    }, 20_000);

    it('rolls back session failure while preserving committed account', async () => {
      const f = await enrollmentSessionFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authSession: {
            async create({ args, query }) {
              await query(args);
              injected = true;
              throw new Error('Synthetic session failure');
            },
          },
        },
      });

      const failingService = f.createService(
        failingClient as unknown as PrismaService,
      );

      await expect(
        f.execute(f.f.proof, failingService),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await f.assertUnchanged();

      await f.assertSession(await f.execute());
    }, 20_000);

    it('rejects expired enrollment without committing an account', async () => {
      const f = await accountCompletionFixture();

      const now = Date.now();

      await prisma.authGoogleEnrollment.update({
        where: { operationId: f.issued.operationId },
        data: {
          createdAt: new Date(now - 301_000),
          expiresAt: new Date(now - 1_000),
        },
      });

      const enrollmentBefore =
        await prisma.authGoogleEnrollment.findUniqueOrThrow({
          where: { operationId: f.issued.operationId },
        });

      const operationBefore =
        await prisma.authOperation.findUniqueOrThrow({
          where: { id: f.issued.operationId },
        });

      const usersBefore = await prisma.user.count();
      const identitiesBefore = await prisma.authIdentity.count();
      const sessionsBefore = await prisma.authSession.count();

      await expect(f.execute())
        .rejects.toMatchObject({ status: 401 });

      expect(await prisma.authGoogleEnrollment.findUniqueOrThrow({
        where: { operationId: f.issued.operationId },
      })).toEqual(enrollmentBefore);

      expect(await prisma.authOperation.findUniqueOrThrow({
        where: { id: f.issued.operationId },
      })).toEqual(operationBefore);

      expect(await prisma.user.count()).toBe(usersBefore);
      expect(await prisma.authIdentity.count()).toBe(identitiesBefore);
      expect(await prisma.authSession.count()).toBe(sessionsBefore);
    });

    it('atomically commits coordinated enrollment account', async () => {
      const f = await accountCompletionFixture();
      const result = await f.execute();

      await f.assertCommitted(result);
    });

    it('rejects replay after account commitment', async () => {
      const f = await accountCompletionFixture();
      const result = await f.execute();
      const before = await f.assertCommitted(result);

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(await f.assertCommitted(result)).toEqual(before);
    });

    it.each([
      'token',
      'browserBinding',
      'cookieSlot',
    ] as const)(
      'rejects incorrect enrollment %s without mutation',
      async (field) => {
        const f = await accountCompletionFixture();
        const generated = credentials.generate();

        await expect(f.execute({
          [field]: field === 'cookieSlot'
            ? generated.cookieSlot
            : generated.credential,
        })).rejects.toMatchObject({ status: 401 });

        await f.assertNotCommitted();
      },
    );

    it('allows exactly one concurrent account commitment', async () => {
      const f = await accountCompletionFixture();

      const results = await Promise.allSettled([
        f.execute(),
        f.execute(),
      ]);

      const successes = results.filter(
        r => r.status === 'fulfilled',
      );

      const failures = results.filter(
        r => r.status === 'rejected',
      );

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].reason)
        .toMatchObject({ status: 409 });

      await f.assertCommitted(successes[0].value);
    }, 20_000);

    it('rolls back account and identity after injected failure', async () => {
      const f = await accountCompletionFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authIdentity: {
            async create({ args, query }) {
              await query(args);
              injected = true;
              throw new Error('Synthetic account commit failure');
            },
          },
        },
      });

      const service =
        new CoordinatedGoogleEnrollmentCompletionService(
          failingClient as unknown as PrismaService,
          f.h.enrollmentSecrets,
        );

      await expect(f.execute({}, service))
        .rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await f.assertNotCommitted();

      const result = await f.execute();
      await f.assertCommitted(result);
    }, 20_000);

    it('commits an atomic coordinated enrollment handoff', async () => {
      const h = await handoffFixture();

      const result = await h.execute();

      await h.assertHandoff(result);
    });


    it.each([
      'existing-email',
      'existing-google-identity',
    ] as const)(
      'rejects enrollment handoff with %s',
      async (conflictKind) => {
        const h = await handoffFixture();

        const username =
          'cp18_' + randomUUID().replace(/-/g, '').slice(0, 12);

        const user = await prisma.user.create({
          data: {
            fullName: 'Checkpoint 18 Conflict Fixture',
            username,
            usernameNormalized: username,
            email: conflictKind === 'existing-email'
              ? h.f.identity.email
              : username + '@example.invalid',
            passwordHash: null,
            emailVerifiedAt: null,
          },
        });

        try {
          if (conflictKind === 'existing-google-identity') {
            await prisma.authIdentity.create({
              data: {
                userId: user.id,
                provider: 'GOOGLE',
                providerUserId: h.f.identity.subject,
              },
            });
          }

          const beforeUser =
            await prisma.user.findUniqueOrThrow({
              where: { id: user.id },
            });

          const beforeIdentities =
            await prisma.authIdentity.findMany({
              where: { userId: user.id },
              orderBy: { id: 'asc' },
            });

          await expect(h.execute())
            .rejects.toMatchObject({ status: 409 });

          await h.assertUnchanged();

          expect(await prisma.user.findUniqueOrThrow({
            where: { id: user.id },
          })).toEqual(beforeUser);

          expect(await prisma.authIdentity.findMany({
            where: { userId: user.id },
            orderBy: { id: 'asc' },
          })).toEqual(beforeIdentities);

          expect(await prisma.authSession.count({
            where: { userId: user.id },
          })).toBe(0);
        } finally {
          await prisma.authIdentity.deleteMany({
            where: { userId: user.id },
          });

          await prisma.user.delete({
            where: { id: user.id },
          });
        }

        const result = await h.execute();

        await h.assertHandoff(result);
      },
      20_000,
    );

    it('rejects replay of a completed handoff', async () => {
      const h = await handoffFixture();

      const result = await h.execute();
      const before = await h.assertHandoff(result);

      await expect(h.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(await h.assertHandoff(result)).toEqual(before);
    });

    it('rejects a substituted verified Google subject', async () => {
      const h = await handoffFixture();

      const identity = await verifySyntheticGoogleIdentity(
        h.f.a.result.nonce,
        TEST_SUBJECT.toLowerCase(),
      );

      await expect(h.service.handoff(
        h.f.a.result.nonce,
        identity,
        h.f.proof,
      )).rejects.toMatchObject({ status: 401 });

      await h.assertUnchanged();
    });

    it.each([
      { email: 'substituted@example.com' },
      { fullName: 'Substituted Google Name' },
    ])('rejects substituted verified identity attributes: %j',
      async (attributes) => {
        const h = await handoffFixture();

        const substituted = await verifySyntheticGoogleIdentity(
          h.f.a.result.nonce,
          h.f.identity.subject,
          attributes,
        );

        expect(substituted.subject).toBe(h.f.identity.subject);

        expect(
          getVerifiedGoogleIdentityDigest(
            substituted,
            h.f.a.result.nonce,
          ),
        ).not.toBe(
          getVerifiedGoogleIdentityDigest(
            h.f.identity,
            h.f.a.result.nonce,
          ),
        );

        await expect(h.service.handoff(
          h.f.a.result.nonce,
          substituted,
          h.f.proof,
        )).rejects.toMatchObject({ status: 401 });

        await h.assertUnchanged();

        const result = await h.execute();
        await h.assertHandoff(result);
      },
    );

    it('rejects handoff without durable identity digest', async () => {
      const h = await handoffFixture();

      await prisma.authGoogleChallenge.update({
        where: { id: h.f.a.challenge.id },
        data: { consumptionIdentityDigest: null },
      });

      const before = await prisma.authGoogleChallenge.findUniqueOrThrow({
        where: { id: h.f.a.challenge.id },
      });

      await expect(h.execute())
        .rejects.toMatchObject({ status: 401 });

      expect(await prisma.authGoogleChallenge.findUniqueOrThrow({
        where: { id: h.f.a.challenge.id },
      })).toEqual(before);

      expect(await prisma.authOperation.count({
        where: {
          contextId: h.f.a.f.contextId,
          kind: 'GOOGLE_ENROLLMENT',
        },
      })).toBe(0);
    });

    it('rejects incorrect operation recovery credentials', async () => {
      const h = await handoffFixture();

      await expect(h.service.handoff(
        h.f.a.result.nonce,
        h.f.identity,
        {
          ...h.f.proof,
          recoveryCredential: credentials.generate().credential,
        },
      )).rejects.toMatchObject({ status: 401 });

      await h.assertUnchanged();
    });

    it('rejects handoff using an unrelated browser context', async () => {
      const h = await handoffFixture();
      const other = await handoffFixture();

      await expect(h.service.handoff(
        h.f.a.result.nonce,
        h.f.identity,
        other.f.proof,
      )).rejects.toMatchObject({ status: 401 });

      await h.assertUnchanged();
      await other.assertUnchanged();
    });

    it('allows exactly one concurrent enrollment handoff', async () => {
      const h = await handoffFixture();

      const results = await Promise.allSettled([
        h.execute(),
        h.execute(),
      ]);

      const successes = results.filter(
        r => r.status === 'fulfilled',
      );

      const failures = results.filter(
        r => r.status === 'rejected',
      );

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].reason).toMatchObject({ status: 409 });

      await h.assertHandoff(successes[0].value);
    }, 20_000);

    it.each([
      'after-successor-insert',
      'after-enrollment-insert',
    ] as const)(
      'rolls back handoff without restoring consumed challenge: %s',
      async (failurePoint) => {
        const h = await handoffFixture();

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            authOperation: {
              async create({ args, query }) {
                const result = await query(args);

                if (
                  failurePoint === 'after-successor-insert' &&
                  args.data.kind === 'GOOGLE_ENROLLMENT'
                ) {
                  injected = true;
                  throw new Error('Synthetic successor failure');
                }

                return result;
              },
            },
            authGoogleEnrollment: {
              async create({ args, query }) {
                const result = await query(args);

                if (failurePoint === 'after-enrollment-insert') {
                  injected = true;
                  throw new Error('Synthetic enrollment failure');
                }

                return result;
              },
            },
          },
        });

        const service = new CoordinatedGoogleEnrollmentHandoffService(
          failingClient as unknown as PrismaService,
          h.enrollmentSecrets,
        );

        await expect(service.handoff(
          h.f.a.result.nonce,
          h.f.identity,
          h.f.proof,
        )).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await h.assertUnchanged();

        const result = await h.execute();

        await h.assertHandoff(result);
      },
      20_000,
    );

    it('rejects fabricated verification evidence without mutation', async () => {
      const f = await consumptionFixture();

      await expect(
        f.service.consume(
          f.a.result.nonce,
          f.a.result.browserBinding,
          f.a.cookieSlot,
          f.proof,
          { ...f.identity },
        ),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnconsumed();
    });

    it('rejects verification evidence bound to another nonce', async () => {
      const f = await consumptionFixture();

      const identity = await verifySyntheticGoogleIdentity(
        secrets.generate().nonce,
        TEST_SUBJECT,
      );

      await expect(
        f.service.consume(
          f.a.result.nonce,
          f.a.result.browserBinding,
          f.a.cookieSlot,
          f.proof,
          identity,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnconsumed();
    });

    it('validates an acknowledged challenge without mutation', async () => {
      const f = await consumptionFixture();

      const service = new CoordinatedGoogleChallengePreflightService(
        prisma as unknown as PrismaService,
        secrets,
      );

      const beforeContext =
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.a.f.contextId },
        });

      for (let i = 0; i < 2; i++) {
        await expect(service.validate(
          f.a.result.nonce,
          f.a.result.browserBinding,
          f.a.cookieSlot,
          f.proof,
        )).resolves.toEqual({ valid: true });

        await f.assertUnconsumed();
      }

      expect(
        await prisma.authBrowserContext.findUniqueOrThrow({
          where: { id: f.a.f.contextId },
        }),
      ).toEqual(beforeContext);

      await f.execute();
      await f.assertConsumed();
    });

    it('rejects incorrect preflight credentials without mutation', async () => {
      const f = await consumptionFixture();

      const service = new CoordinatedGoogleChallengePreflightService(
        prisma as unknown as PrismaService,
        secrets,
      );

      const wrong = credentials.generate();
      const wrongChallenge = secrets.generate();

      for (const args of [
        [wrongChallenge.nonce, f.a.result.browserBinding, f.a.cookieSlot, f.proof],
        [f.a.result.nonce, wrongChallenge.browserBinding, f.a.cookieSlot, f.proof],
        [f.a.result.nonce, f.a.result.browserBinding, wrong.cookieSlot, f.proof],
        [f.a.result.nonce, f.a.result.browserBinding, f.a.cookieSlot, {
          ...f.proof,
          recoveryCredential: wrong.credential,
        }],
        [f.a.result.nonce, f.a.result.browserBinding, f.a.cookieSlot, {
          ...f.proof,
          context: {
            ...f.proof.context,
            credential: wrong.credential,
          },
        }],
        [f.a.result.nonce, f.a.result.browserBinding, f.a.cookieSlot, {
          ...f.proof,
          context: {
            ...f.proof.context,
            expectedRevision: f.proof.context.expectedRevision + 1n,
          },
        }],
      ] as const) {
        await expect(service.validate(
          args[0], args[1], args[2], args[3],
        )).rejects.toMatchObject({ status: 401 });

        await f.assertUnconsumed();
      }
    });

    it('rejects preflight after permanent consumption', async () => {
      const f = await consumptionFixture();

      const service = new CoordinatedGoogleChallengePreflightService(
        prisma as unknown as PrismaService,
        secrets,
      );

      await f.execute();

      const before = await f.assertConsumed();

      await expect(service.validate(
        f.a.result.nonce,
        f.a.result.browserBinding,
        f.a.cookieSlot,
        f.proof,
      )).rejects.toMatchObject({ status: 401 });

      expect(await f.assertConsumed()).toEqual(before);
    });

    it('rejects preflight for another browser context', async () => {
      const f = await consumptionFixture();
      const other = await consumptionFixture();

      const service = new CoordinatedGoogleChallengePreflightService(
        prisma as unknown as PrismaService,
        secrets,
      );

      await expect(service.validate(
        f.a.result.nonce,
        f.a.result.browserBinding,
        f.a.cookieSlot,
        other.proof,
      )).rejects.toMatchObject({ status: 401 });

      await f.assertUnconsumed();
      await other.assertUnconsumed();
    });

    it('rejects expired challenge preflight without mutation', async () => {
      const f = await consumptionFixture();

      const service = new CoordinatedGoogleChallengePreflightService(
        prisma as unknown as PrismaService,
        secrets,
      );

      const clock = await prisma.$queryRaw<Array<{ now: Date }>>`
        SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const now = clock[0].now.getTime();

      const expired = await prisma.authGoogleChallenge.update({
        where: { id: f.a.challenge.id },
        data: {
          createdAt: new Date(now - 600000),
          expiresAt: new Date(now - 300000),
        },
      });

      await expect(service.validate(
        f.a.result.nonce,
        f.a.result.browserBinding,
        f.a.cookieSlot,
        f.proof,
      )).rejects.toMatchObject({ status: 401 });

      expect(
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: expired.id },
        }),
      ).toEqual(expired);
    });

    it('permanently consumes and binds a challenge', async () => {
      const f = await consumptionFixture();

      await expect(f.execute()).resolves.toEqual({
        consumed: true,
        operationId: f.login.id,
      });

      await f.assertConsumed();
    });

    it('rejects repeated consumption without mutation', async () => {
      const f = await consumptionFixture();

      await f.execute();

      const before = await f.assertConsumed();

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(await f.assertConsumed()).toEqual(before);
    });

    it('rejects incorrect nonce, binding and cookie slot', async () => {
      const f = await consumptionFixture();
      const wrong = secrets.generate();

      for (const args of [
        [wrong.nonce, f.a.result.browserBinding, f.a.cookieSlot],
        [f.a.result.nonce, wrong.browserBinding, f.a.cookieSlot],
        [f.a.result.nonce, f.a.result.browserBinding, credentials.generate().cookieSlot],
      ]) {
        await expect(
          f.service.consume(
            args[0], args[1], args[2], f.proof,
            f.identity,
          ),
        ).rejects.toMatchObject({ status: 401 });

        await f.assertUnconsumed();
      }
    });

    it('rejects a challenge belonging to another context', async () => {
      const f = await consumptionFixture();
      const other = await consumptionFixture();

      await expect(
        f.service.consume(
          f.a.result.nonce,
          f.a.result.browserBinding,
          f.a.cookieSlot,
          other.proof,
          f.identity,
        ),
      ).rejects.toMatchObject({ status: 401 });

      await f.assertUnconsumed();
      await other.assertUnconsumed();
    });

    it('rejects an unacknowledged challenge', async () => {
      const a = await acknowledgementFixture();
      const other = await fixture('GOOGLE_LOGIN');

      const service =
        new CoordinatedGoogleChallengeConsumptionService(
          prisma as unknown as PrismaService,
          secrets,
        );

      await expect(
        service.consume(
          a.result.nonce,
          a.result.browserBinding,
          a.cookieSlot,
          other.proof,
          await verifySyntheticGoogleIdentity(
            a.result.nonce, TEST_SUBJECT,
          ),
        ),
      ).rejects.toMatchObject({ status: 401 });

      await a.assertUnchanged();
      await assertRollback(other);
    });

    it('rejects an expired acknowledged challenge', async () => {
      const f = await consumptionFixture();

      const clock = await prisma.$queryRaw<
        Array<{ now: Date }>
      >`
        SELECT
          (clock_timestamp() AT TIME ZONE 'UTC') AS now
      `;

      const now = clock[0].now.getTime();

      const expired =
        await prisma.authGoogleChallenge.update({
          where: { id: f.a.challenge.id },
          data: {
            createdAt: new Date(now - 600_000),
            expiresAt: new Date(now - 300_000),
          },
        });

      await expect(f.execute())
        .rejects.toMatchObject({ status: 401 });

      expect(
        await prisma.authGoogleChallenge.findUniqueOrThrow({
          where: { id: expired.id },
        }),
      ).toEqual(expired);
    });

    it('permits only one concurrent consumption', async () => {
      const f = await consumptionFixture();

      const results = await Promise.allSettled([
        f.execute(),
        f.execute(),
      ]);

      expect(
        results.filter(r => r.status === 'fulfilled'),
      ).toHaveLength(1);

      const failures = results.filter(
        r => r.status === 'rejected',
      );

      expect(failures).toHaveLength(1);

      expect(failures[0].reason)
        .toMatchObject({ status: 409 });

      await f.assertConsumed();
    }, 20_000);

    it('rolls back consumption if fence release fails', async () => {
      const f = await consumptionFixture();

      let injected = false;

      const failingClient = prisma.$extends({
        query: {
          authOperation: {
            async updateMany({ args, query }) {
              const result = await query(args);

              if (
                args.data.status === 'PREPARED'
                && result.count === 1
              ) {
                injected = true;
                throw new Error(
                  'Synthetic consumption rollback failure',
                );
              }

              return result;
            },
          },
        },
      });

      const service =
        new CoordinatedGoogleChallengeConsumptionService(
          failingClient as unknown as PrismaService,
          secrets,
        );

      await expect(
        service.consume(
          f.a.result.nonce,
          f.a.result.browserBinding,
          f.a.cookieSlot,
          f.proof,
          f.identity,
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(injected).toBe(true);

      await f.assertUnconsumed();

      await f.execute();

      await f.assertConsumed();
    }, 20_000);

    it('commits challenge and operation atomically', async () => {
      const f = await fixture();

      const result =
        await issuance.issueCoordinated(f.proof);

      await assertCommitted(f, result);
    });

    it('rejects an incorrect recovery credential', async () => {
      const f = await fixture();

      await expect(
        issuance.issueCoordinated({
          ...f.proof,
          recoveryCredential:
            credentials.generate().credential,
        }),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
    });

    it('rejects a different operation purpose', async () => {
      const f = await fixture('GOOGLE_LOGIN');

      await expect(
        issuance.issueCoordinated(f.proof),
      ).rejects.toMatchObject({ status: 401 });

      await assertRollback(f);
    });

    it('rejects an unconfirmed recovery credential', async () => {
      const f = await fixture('GOOGLE_CHALLENGE', false);

      await expect(
        issuance.issueCoordinated(f.proof),
      ).rejects.toMatchObject({ status: 409 });

      await assertRollback(f);
    });

    it('rejects repeated execution after commit', async () => {
      const f = await fixture();

      const result =
        await issuance.issueCoordinated(f.proof);

      await expect(
        issuance.issueCoordinated(f.proof),
      ).rejects.toMatchObject({ status: 409 });

      await assertCommitted(f, result);
    });

    it('allows exactly one concurrent issuance', async () => {
      const f = await fixture();

      const results = await Promise.allSettled([
        issuance.issueCoordinated(f.proof),
        issuance.issueCoordinated(f.proof),
      ]);

      const successes = results.filter(
        result => result.status === 'fulfilled',
      );

      const failures = results.filter(
        result => result.status === 'rejected',
      );

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      const success = successes[0];
      const failure = failures[0];

      if (
        success?.status !== 'fulfilled' ||
        failure?.status !== 'rejected'
      ) {
        throw new Error('Unexpected concurrent outcome.');
      }

      expect(failure.reason)
        .toMatchObject({ status: 409 });

      await assertCommitted(f, success.value);
    }, 20_000);

    it.each([
      'after-challenge-insert',
      'after-operation-commit-update',
    ] as const)(
      'rolls back all mutations on failure %s',
      async (failurePoint) => {
        const f = await fixture();

        let injected = false;

        const failingClient = prisma.$extends({
          query: {
            authGoogleChallenge: {
              async create({ args, query }) {
                const result = await query(args);

                if (
                  failurePoint === 'after-challenge-insert'
                ) {
                  injected = true;
                  throw new Error('Synthetic rollback failure');
                }

                return result;
              },
            },

            authOperation: {
              async updateMany({ args, query }) {
                const result = await query(args);

                if (
                  failurePoint ===
                    'after-operation-commit-update' &&
                  args.data.status === 'COMMITTED' &&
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

        const failingIssuance =
          new GoogleChallengeIssuanceService(
            failingClient as unknown as PrismaService,
            secrets,
          );

        await expect(
          failingIssuance.issueCoordinated(f.proof),
        ).rejects.toMatchObject({ status: 503 });

        expect(injected).toBe(true);

        await assertRollback(f);

        // Re-execute only after rollback has been verified.
        const result =
          await issuance.issueCoordinated(f.proof);

        await assertCommitted(f, result);
      },
      20_000,
    );
  },
);

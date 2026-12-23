import {
  canAbandonUnconfirmedOperation,
  type OperationAbandonmentSnapshot,
} from './auth-operation-abandonment.policy.js';

import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';

import type { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
  operationRecoveryExpiry,
} from '../browser-context/browser-context-lifecycle.policy.js';

import type { BrowserContextLifecycleSnapshot } from '../browser-context/browser-context-lifecycle.policy.js';

import {
  isOperationKind,
  isValidContextRevision,
  matchesContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

import type {
  AuthOperationLifecycleKind,
  AuthOperationLifecycleStatus,
} from './auth-operation-lifecycle.policy.js';

interface LockedContext extends BrowserContextLifecycleSnapshot {
  id: string;
  cookieSlot: string;
  credentialHash: string;
}

interface LockedOperation {
  id: string;
  contextId: string;
  kind: AuthOperationLifecycleKind;
  status: AuthOperationLifecycleStatus;
  recoveryTokenHash: string;
  recoveryCookieSlot: string;
  expectedContextRevision: bigint;
  createdAt: Date;
  expiresAt: Date;
  credentialConfirmedAt: Date | null;
}

export interface ContextProof {
  readonly cookieSlot: unknown;
  readonly credential: unknown;
  readonly expectedRevision: unknown;
}

export interface PreparedAuthOperation {
  readonly id: string;
  readonly kind: AuthOperationLifecycleKind;
  readonly recoveryCredential: string;
  readonly recoveryCookieSlot: string;
  readonly expiresAt: Date;
}

const DURABLE_PREPARATION_KINDS = [
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
  'SESSION_LOGOUT',
] as const;

type DurablePreparationKind = (typeof DURABLE_PREPARATION_KINDS)[number];

function isDurablePreparationKind(
  value: unknown,
): value is DurablePreparationKind {
  return DURABLE_PREPARATION_KINDS.some((kind) => kind === value);
}

function isPreparationRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
}

const OPTIONS = {
  isolationLevel: 'ReadCommitted',
  maxWait: 5000,
  timeout: 10000,
} as const;

const UNRESOLVED = [
  'PREPARED',
  'PROCESSING',
  'ACCOUNT_COMMITTED',
  'COMMITTED',
  'RECOVERY_REQUIRED',
] as const;

interface LockedAbandonmentOperation extends OperationAbandonmentSnapshot {
  id: string;
  contextId: string;
}

@Injectable()
export class AuthOperationPersistenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: BrowserContextCredentialService,
  ) {}

  private async databaseNow(tx: Prisma.TransactionClient): Promise<Date> {
    const rows = await tx.$queryRaw<
      Array<{ now: Date }>
    >`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`;

    const now = rows[0]?.now;

    if (
      rows.length !== 1 ||
      !(now instanceof Date) ||
      !Number.isFinite(now.getTime())
    ) {
      throw new Error('Authentication database clock unavailable');
    }

    return now;
  }

  private validateProof(proof: ContextProof): void {
    if (
      !proof ||
      !this.credentials.isValidCookieSlot(proof.cookieSlot) ||
      !this.credentials.isValidCredential(proof.credential) ||
      !isValidContextRevision(proof.expectedRevision)
    ) {
      throw new UnauthorizedException('Invalid authentication context');
    }
  }

  private async lockContext(
    tx: Prisma.TransactionClient,
    proof: ContextProof,
  ): Promise<LockedContext> {
    const rows = await tx.$queryRaw<LockedContext[]>`
      SELECT
        id,
        "cookieSlot",
        "credentialHash",
        status,
        revision,
        "createdAt",
        "expiresAt"
      FROM "AuthBrowserContext"
      WHERE "cookieSlot" = ${proof.cookieSlot}
      FOR UPDATE
    `;

    const context = rows[0];

    if (
      rows.length !== 1 ||
      !context ||
      context.cookieSlot !== proof.cookieSlot ||
      !this.credentials.matchesCredential(
        proof.credential,
        context.credentialHash,
      )
    ) {
      throw new UnauthorizedException('Invalid authentication context');
    }

    const now = await this.databaseNow(tx);

    this.assertContextEligible(context, proof, now);

    return context;
  }

  private assertContextEligible(
    context: LockedContext,
    proof: ContextProof,
    now: Date,
  ): void {
    if (
      !isContextActiveWithinLifetime(context, now) ||
      !matchesContextRevision(proof.expectedRevision, context.revision)
    ) {
      throw new ConflictException('Authentication context unavailable');
    }
  }

  async prepare(
    proof: ContextProof,
    kind: unknown,
  ): Promise<PreparedAuthOperation> {
    return this.prepareInternal(proof, kind, null);
  }

  async prepareDurable(
    proof: ContextProof,
    kind: unknown,
    requestId: unknown,
  ): Promise<PreparedAuthOperation> {
    this.validateProof(proof);

    if (!isDurablePreparationKind(kind) || !isPreparationRequestId(requestId)) {
      throw new ConflictException('Invalid authentication preparation request');
    }

    return this.prepareInternal(proof, kind, requestId);
  }

  private async prepareInternal(
    proof: ContextProof,
    kind: unknown,
    requestId: string | null,
  ): Promise<PreparedAuthOperation> {
    this.validateProof(proof);

    if (
      !isOperationKind(kind) ||
      kind === 'PASSWORD_RESET' ||
      kind === 'SESSION_RECOVERY'
    ) {
      throw new ConflictException('Unsupported context operation');
    }

    const generated = this.credentials.generate();

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const context = await this.lockContext(tx, proof);

      if (requestId !== null) {
        if (context.revision < 1n || !isDurablePreparationKind(kind)) {
          throw new ConflictException('Authentication preparation unavailable');
        }

        const existing = await tx.authPreparationRequest.findUnique({
          where: {
            contextId_requestId: {
              contextId: context.id,
              requestId,
            },
          },
          select: {
            requestId: true,
          },
        });

        // An existing request is never replayed.
        // This includes cancelled requests and
        // successfully prepared requests.
        if (existing !== null) {
          throw new ConflictException(
            'Authentication preparation requires reconciliation',
          );
        }
      }

      const unresolved = await tx.authOperation.count({
        where: {
          contextId: context.id,
          status: {
            in: [...UNRESOLVED],
          },
        },
      });

      if (unresolved !== 0) {
        throw new ConflictException('Authentication operation unresolved');
      }

      const createdAt = await this.databaseNow(tx);

      this.assertContextEligible(context, proof, createdAt);

      const expiresAt = operationRecoveryExpiry(createdAt);

      const operation = await tx.authOperation.create({
        data: {
          contextId: context.id,
          kind,
          status: 'PREPARED',
          expectedContextRevision: context.revision,
          recoveryTokenHash: generated.credentialHash,
          recoveryCookieSlot: generated.cookieSlot,
          createdAt,
          expiresAt,
        },
        select: {
          id: true,
          kind: true,
          recoveryCookieSlot: true,
          expiresAt: true,
        },
      });

      if (requestId !== null) {
        await tx.authPreparationRequest.create({
          data: {
            contextId: context.id,
            requestId,
            contextRevision: context.revision,
            kind,
            status: 'PREPARED',
            operationId: operation.id,
            createdAt,
          },
        });
      }

      return {
        id: operation.id,
        kind: operation.kind,
        recoveryCredential: generated.credential,
        recoveryCookieSlot: operation.recoveryCookieSlot,
        expiresAt: operation.expiresAt,
      };
    }, OPTIONS);
  }

  private async lockAbandonablePreparation(
    tx: Prisma.TransactionClient,
    context: LockedContext,
    proof: ContextProof,
  ): Promise<LockedAbandonmentOperation | null> {
    const rows = await tx.$queryRaw<LockedAbandonmentOperation[]>`
      SELECT
        o.id,
        o."contextId",
        o.kind,
        o.status,
        o."expectedContextRevision",
        o."createdAt",
        o."expiresAt",
        o."credentialConfirmedAt",
        o."processingDeadlineAt",
        o."accountCommittedAt",
        o."committedAt",
        o."acknowledgedAt",
        o."resolvedAt",
        o."userId",
        o."sessionId",
        o."successorOperationId",
        o."refreshOutcome",
        (
          EXISTS (
            SELECT 1 FROM "AuthSession" s
            WHERE s."creationOperationId" = o.id
          )
          OR EXISTS (
            SELECT 1 FROM "AuthRefreshTokenHistory" h
            WHERE h."rotationOperationId" = o.id
          )
          OR EXISTS (
            SELECT 1 FROM "AuthGoogleChallenge" g
            WHERE g."operationId" = o.id
               OR g."consumptionOperationId" = o.id
          )
          OR EXISTS (
            SELECT 1 FROM "AuthGoogleEnrollment" e
            WHERE e."operationId" = o.id
          )
          OR EXISTS (
            SELECT 1 FROM "AuthOperation" p
            WHERE p."successorOperationId" = o.id
          )
        ) AS "hasLinkedMutation"
      FROM "AuthOperation" o
      WHERE o."contextId" = ${context.id}::uuid
        AND o.status IN (
          'PREPARED',
          'PROCESSING',
          'ACCOUNT_COMMITTED',
          'COMMITTED',
          'RECOVERY_REQUIRED'
        )
      FOR UPDATE OF o
    `;

    const now = await this.databaseNow(tx);

    this.assertContextEligible(context, proof, now);

    if (rows.length === 0) {
      return null;
    }

    const operation = rows[0];

    if (
      rows.length !== 1 ||
      operation.contextId !== context.id ||
      !canAbandonUnconfirmedOperation(operation, context.revision, now)
    ) {
      throw new ConflictException(
        'Authentication operation requires reconciliation',
      );
    }

    return operation;
  }

  async findAbandonablePreparation(proof: ContextProof): Promise<Readonly<{
    operationId: string;
    kind: string;
    expiresAt: Date;
  }> | null> {
    this.validateProof(proof);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const context = await this.lockContext(tx, proof);

      const operation = await this.lockAbandonablePreparation(
        tx,
        context,
        proof,
      );

      if (!operation) {
        return null;
      }

      const durableRequest = await tx.authPreparationRequest.findUnique({
        where: {
          operationId: operation.id,
        },
      });

      if (durableRequest !== null) {
        throw new ConflictException(
          'Authentication operation requires reconciliation',
        );
      }

      return Object.freeze({
        operationId: operation.id,
        kind: operation.kind,
        expiresAt: operation.expiresAt,
      });
    }, OPTIONS);
  }

  private async cancelLockedPreparation(
    tx: Prisma.TransactionClient,
    context: LockedContext,
    expectedOperationId: string,
  ): Promise<void> {
    const updated = await tx.$queryRaw<Array<{ id: string }>>`
        WITH boundary AS (
          SELECT date_trunc(
            'milliseconds',
            clock_timestamp() AT TIME ZONE 'UTC'
          ) AS now
        )
        UPDATE "AuthOperation" o
        SET status = 'CANCELLED',
            "resolvedAt" = boundary.now,
            "updatedAt" = boundary.now
        FROM boundary, "AuthBrowserContext" c
        WHERE o.id = ${expectedOperationId}::uuid
          AND o."contextId" = ${context.id}::uuid
          AND c.id = o."contextId"
          AND c.status = 'ACTIVE'
          AND c.revision = ${context.revision}
          AND c."createdAt" <= boundary.now
          AND c."expiresAt" > boundary.now
          AND o."expectedContextRevision" = c.revision
          AND o.status = 'PREPARED'
          AND o.kind IN (
            'EMAIL_LOGIN',
            'GOOGLE_CHALLENGE',
            'GOOGLE_LOGIN',
            'SESSION_REFRESH',
            'SESSION_RESTORE',
            'SESSION_LOGOUT'
          )
          AND o."createdAt" <= boundary.now
          AND o."expiresAt" > boundary.now
          AND o."expiresAt" =
            o."createdAt" + INTERVAL '24 hours'
          AND o."credentialConfirmedAt" IS NULL
          AND o."processingDeadlineAt" IS NULL
          AND o."accountCommittedAt" IS NULL
          AND o."committedAt" IS NULL
          AND o."acknowledgedAt" IS NULL
          AND o."resolvedAt" IS NULL
          AND o."userId" IS NULL
          AND o."sessionId" IS NULL
          AND o."successorOperationId" IS NULL
          AND o."refreshOutcome" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "AuthSession" s
            WHERE s."creationOperationId" = o.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM "AuthRefreshTokenHistory" h
            WHERE h."rotationOperationId" = o.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM "AuthGoogleChallenge" g
            WHERE g."operationId" = o.id
               OR g."consumptionOperationId" = o.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM "AuthGoogleEnrollment" e
            WHERE e."operationId" = o.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM "AuthOperation" p
            WHERE p."successorOperationId" = o.id
          )
        RETURNING o.id
      `;

    if (updated.length !== 1 || updated[0]?.id !== expectedOperationId) {
      throw new ConflictException('Authentication operation unavailable');
    }
  }

  async abandonPreparation(
    proof: ContextProof,
    expectedOperationId: unknown,
  ): Promise<
    Readonly<{
      operationId: string;
      cancelled: true;
    }>
  > {
    this.validateProof(proof);

    if (
      typeof expectedOperationId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        expectedOperationId,
      )
    ) {
      throw new ConflictException('Authentication operation unavailable');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const context = await this.lockContext(tx, proof);

      const operation = await this.lockAbandonablePreparation(
        tx,
        context,
        proof,
      );

      if (!operation || operation.id !== expectedOperationId) {
        throw new ConflictException('Authentication operation unavailable');
      }

      const durableRequest = await tx.authPreparationRequest.findUnique({
        where: {
          operationId: expectedOperationId,
        },
      });

      if (durableRequest !== null) {
        throw new ConflictException('Authentication operation unavailable');
      }

      await this.cancelLockedPreparation(tx, context, expectedOperationId);

      return Object.freeze({
        operationId: expectedOperationId,
        cancelled: true as const,
      });
    }, OPTIONS);
  }

  async durablePreparationStatus(
    proof: ContextProof,
    kind: unknown,
    requestId: unknown,
  ): Promise<
    Readonly<
      | {
          requestId: string;
          outcome: 'NOT_RECORDED' | 'CANCELLED';
        }
      | {
          requestId: string;
          outcome: 'ABANDONABLE';
          operationId: string;
          expiresAt: Date;
        }
    >
  > {
    this.validateProof(proof);

    if (!isDurablePreparationKind(kind) || !isPreparationRequestId(requestId)) {
      throw new ConflictException('Invalid authentication preparation request');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const context = await this.lockContext(tx, proof);

      if (context.revision < 1n) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      const request = await tx.authPreparationRequest.findUnique({
        where: {
          contextId_requestId: {
            contextId: context.id,
            requestId,
          },
        },
      });

      const now = await this.databaseNow(tx);

      this.assertContextEligible(context, proof, now);

      if (request === null) {
        return Object.freeze({
          requestId,
          outcome: 'NOT_RECORDED' as const,
        });
      }

      if (
        request.contextId !== context.id ||
        request.requestId !== requestId ||
        request.contextRevision !== context.revision ||
        request.kind !== kind ||
        !Number.isFinite(request.createdAt.getTime()) ||
        request.createdAt < context.createdAt ||
        request.createdAt > now
      ) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      if (request.status === 'CANCELLED') {
        if (
          request.cancelledAt === null ||
          !Number.isFinite(request.cancelledAt.getTime()) ||
          request.cancelledAt < request.createdAt ||
          request.cancelledAt > now
        ) {
          throw new ConflictException('Authentication preparation unavailable');
        }

        if (request.operationId !== null) {
          const operation = await tx.authOperation.findUnique({
            where: { id: request.operationId },
            select: {
              id: true,
              contextId: true,
              kind: true,
              status: true,
              expectedContextRevision: true,
              createdAt: true,
              credentialConfirmedAt: true,
              resolvedAt: true,
            },
          });

          if (
            !operation ||
            operation.id !== request.operationId ||
            operation.contextId !== context.id ||
            operation.kind !== kind ||
            operation.expectedContextRevision !== context.revision ||
            operation.status !== 'CANCELLED' ||
            operation.createdAt.getTime() !== request.createdAt.getTime() ||
            operation.credentialConfirmedAt !== null ||
            operation.resolvedAt === null ||
            !Number.isFinite(operation.resolvedAt.getTime()) ||
            operation.resolvedAt < request.createdAt ||
            operation.resolvedAt > request.cancelledAt
          ) {
            throw new ConflictException(
              'Authentication preparation unavailable',
            );
          }
        }

        return Object.freeze({
          requestId,
          outcome: 'CANCELLED' as const,
        });
      }

      if (
        request.status !== 'PREPARED' ||
        request.cancelledAt !== null ||
        request.operationId === null
      ) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      const operation = await this.lockAbandonablePreparation(
        tx,
        context,
        proof,
      );

      if (
        !operation ||
        operation.id !== request.operationId ||
        operation.kind !== kind ||
        operation.createdAt.getTime() !== request.createdAt.getTime()
      ) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      return Object.freeze({
        requestId,
        outcome: 'ABANDONABLE' as const,
        operationId: operation.id,
        expiresAt: operation.expiresAt,
      });
    }, OPTIONS);
  }

  async cancelDurablePreparation(
    proof: ContextProof,
    kind: unknown,
    requestId: unknown,
  ): Promise<
    Readonly<{
      requestId: string;
      cancelled: true;
    }>
  > {
    this.validateProof(proof);

    if (!isDurablePreparationKind(kind) || !isPreparationRequestId(requestId)) {
      throw new ConflictException('Invalid authentication preparation request');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const context = await this.lockContext(tx, proof);

      if (context.revision < 1n) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      const key = {
        contextId: context.id,
        requestId,
      };

      const request = await tx.authPreparationRequest.findUnique({
        where: {
          contextId_requestId: key,
        },
      });

      if (
        request !== null &&
        (request.contextRevision !== context.revision || request.kind !== kind)
      ) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      const now = await this.databaseNow(tx);

      this.assertContextEligible(context, proof, now);

      if (request === null) {
        await tx.authPreparationRequest.create({
          data: {
            ...key,
            contextRevision: context.revision,
            kind,
            status: 'CANCELLED',
            operationId: null,
            createdAt: now,
            cancelledAt: now,
          },
        });
      } else if (request.status === 'PREPARED') {
        const operation = await this.lockAbandonablePreparation(
          tx,
          context,
          proof,
        );

        if (
          !operation ||
          request.operationId !== operation.id ||
          operation.kind !== kind ||
          operation.createdAt.getTime() !== request.createdAt.getTime()
        ) {
          throw new ConflictException('Authentication preparation unavailable');
        }

        await this.cancelLockedPreparation(tx, context, operation.id);

        const cancelledAt = await this.databaseNow(tx);

        this.assertContextEligible(context, proof, cancelledAt);

        const updated = await tx.authPreparationRequest.updateMany({
          where: {
            ...key,
            contextRevision: context.revision,
            kind,
            status: 'PREPARED',
            operationId: operation.id,
            cancelledAt: null,
          },
          data: {
            status: 'CANCELLED',
            cancelledAt,
          },
        });

        if (updated.count !== 1) {
          throw new ConflictException('Authentication preparation unavailable');
        }
      } else if (
        request.status !== 'CANCELLED' ||
        request.cancelledAt === null ||
        request.cancelledAt < request.createdAt ||
        request.cancelledAt > now
      ) {
        throw new ConflictException('Authentication preparation unavailable');
      }

      return Object.freeze({
        requestId,
        cancelled: true as const,
      });
    }, OPTIONS);
  }

  async confirmCredential(
    proof: ContextProof,
    recoveryCookieSlot: unknown,
    recoveryCredential: unknown,
    expectedKind: unknown,
  ): Promise<{
    id: string;
    confirmed: true;
  }> {
    this.validateProof(proof);

    if (
      !this.credentials.isValidCookieSlot(recoveryCookieSlot) ||
      !this.credentials.isValidCredential(recoveryCredential) ||
      !isOperationKind(expectedKind) ||
      expectedKind === 'PASSWORD_RESET' ||
      expectedKind === 'SESSION_RECOVERY'
    ) {
      throw new UnauthorizedException('Invalid operation credential');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      // Global lock order:
      // browser context before operation.
      const context = await this.lockContext(tx, proof);

      const rows = await tx.$queryRaw<LockedOperation[]>`
        SELECT
          id,
          "contextId",
          kind,
          status,
          "recoveryTokenHash",
          "recoveryCookieSlot",
          "expectedContextRevision",
          "createdAt",
          "expiresAt",
          "credentialConfirmedAt"
        FROM "AuthOperation"
        WHERE "contextId" = ${context.id}::uuid
          AND "recoveryCookieSlot" =
            ${recoveryCookieSlot}
        FOR UPDATE
      `;

      const operation = rows[0];

      if (
        rows.length !== 1 ||
        !operation ||
        operation.contextId !== context.id ||
        operation.kind !== expectedKind ||
        operation.recoveryCookieSlot !== recoveryCookieSlot ||
        !this.credentials.matchesCredential(
          recoveryCredential,
          operation.recoveryTokenHash,
        )
      ) {
        throw new UnauthorizedException('Invalid operation credential');
      }

      const now = await this.databaseNow(tx);

      this.assertContextEligible(context, proof, now);

      if (
        operation.status !== 'PREPARED' ||
        !matchesContextRevision(
          operation.expectedContextRevision,
          context.revision,
        ) ||
        !isRecoveryCredentialWithinLifetime(
          operation.createdAt,
          operation.expiresAt,
          now,
        )
      ) {
        throw new ConflictException('Authentication operation unavailable');
      }

      // Confirmation is idempotent only while
      // the operation remains eligible.
      if (operation.credentialConfirmedAt !== null) {
        const confirmedAt = operation.credentialConfirmedAt;

        if (
          !(confirmedAt instanceof Date) ||
          !Number.isFinite(confirmedAt.getTime()) ||
          confirmedAt < operation.createdAt ||
          confirmedAt >= operation.expiresAt ||
          confirmedAt > now
        ) {
          throw new ConflictException('Authentication operation unavailable');
        }

        return {
          id: operation.id,
          confirmed: true as const,
        };
      }

      const updated = await tx.authOperation.updateMany({
        where: {
          id: operation.id,
          contextId: context.id,
          kind: expectedKind,
          status: 'PREPARED',
          expectedContextRevision: context.revision,
          credentialConfirmedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          credentialConfirmedAt: now,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException('Authentication operation unavailable');
      }

      return {
        id: operation.id,
        confirmed: true as const,
      };
    }, OPTIONS);
  }
}

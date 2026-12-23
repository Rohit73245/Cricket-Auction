import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
} from '../browser-context/browser-context-lifecycle.policy.js';

import {
  validateFenceProof,
  type OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  classifyOperationStatus,
} from '../operation/auth-operation-status.policy.js';

import {
  configureSessionTransaction,
  SESSION_TRANSACTION_OPTIONS,
} from '../session/session-transaction.policy.js';

import {
  GOOGLE_ENROLLMENT_SECRET_POLICY,
} from './google-enrollment-secret.service.js';

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid Google enrollment verification request.',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Google enrollment successor unavailable.',
  );
}

@Injectable()
export class CoordinatedGoogleSuccessorVerificationService {
  private readonly credentials =
    new BrowserContextCredentialService();

  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async verify(
    predecessorProof: OperationFenceProof,
    successorProof: OperationFenceProof,
  ): Promise<Readonly<{
    verified: true;
    predecessorOperationId: string;
    successorOperationId: string;
    contextRevision: bigint;
    operationExpiresAt: Date;
    enrollmentExpiresAt: Date;
    enrollmentSlot: string;
  }>> {
    validateFenceProof(
      predecessorProof,
      this.credentials,
    );

    validateFenceProof(
      successorProof,
      this.credentials,
    );

    const contextProof = predecessorProof.context;

    if (
      predecessorProof.expectedKind !== 'GOOGLE_LOGIN'
      || successorProof.expectedKind !== 'GOOGLE_ENROLLMENT'
      || contextProof.cookieSlot !==
        successorProof.context.cookieSlot
      || contextProof.credential !==
        successorProof.context.credential
      || contextProof.expectedRevision !==
        successorProof.context.expectedRevision
      || predecessorProof.recoveryCookieSlot ===
        successorProof.recoveryCookieSlot
      || predecessorProof.recoveryCredential ===
        successorProof.recoveryCredential
      || predecessorProof.recoveryCookieSlot ===
        contextProof.cookieSlot
      || successorProof.recoveryCookieSlot ===
        contextProof.cookieSlot
      || predecessorProof.recoveryCredential ===
        contextProof.credential
      || successorProof.recoveryCredential ===
        contextProof.credential
    ) {
      throw unauthorized();
    }

    try {
      return await this.prisma.$transaction(
        async tx => {
          await configureSessionTransaction(tx);

          const contexts = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthBrowserContext"
            WHERE "cookieSlot" = ${contextProof.cookieSlot}
            FOR UPDATE
          `;

          if (contexts.length !== 1) {
            throw unauthorized();
          }

          const context =
            await tx.authBrowserContext.findUniqueOrThrow({
              where: { id: contexts[0].id },
            });

          if (
            context.cookieSlot !== contextProof.cookieSlot
            || !this.credentials.matchesCredential(
              contextProof.credential,
              context.credentialHash,
            )
          ) {
            throw unauthorized();
          }

          const predecessors = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthOperation"
            WHERE "contextId" = ${context.id}::uuid
              AND "kind" = 'GOOGLE_LOGIN'
              AND "recoveryCookieSlot" =
                ${predecessorProof.recoveryCookieSlot}
            FOR UPDATE
          `;

          if (predecessors.length !== 1) {
            throw unauthorized();
          }

          const predecessor =
            await tx.authOperation.findUniqueOrThrow({
              where: { id: predecessors[0].id },
            });

          if (
            !this.credentials.matchesCredential(
              predecessorProof.recoveryCredential,
              predecessor.recoveryTokenHash,
            )
          ) {
            throw unauthorized();
          }

          if (
            predecessor.status !== 'HANDED_OFF'
            || predecessor.successorOperationId === null
            || predecessor.processingDeadlineAt !== null
          ) {
            throw unavailable();
          }

          const successors = await tx.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT id
            FROM "AuthOperation"
            WHERE id =
              ${predecessor.successorOperationId}::uuid
              AND "contextId" = ${context.id}::uuid
              AND "kind" = 'GOOGLE_ENROLLMENT'
              AND "recoveryCookieSlot" =
                ${successorProof.recoveryCookieSlot}
            FOR UPDATE
          `;

          if (successors.length !== 1) {
            throw unauthorized();
          }

          const successor =
            await tx.authOperation.findUniqueOrThrow({
              where: { id: successors[0].id },
            });

          if (
            !this.credentials.matchesCredential(
              successorProof.recoveryCredential,
              successor.recoveryTokenHash,
            )
          ) {
            throw unauthorized();
          }

          const enrollments = await tx.$queryRaw<
            Array<{
              operationId: string;
              cookieSlot: string | null;
              createdAt: Date;
              expiresAt: Date;
              consumedAt: Date | null;
            }>
          >`
            SELECT
              "operationId",
              "cookieSlot",
              "createdAt",
              "expiresAt",
              "consumedAt"
            FROM "AuthGoogleEnrollment"
            WHERE "operationId" = ${successor.id}::uuid
            FOR UPDATE
          `;

          const enrollment = enrollments[0];

          const clocks = await tx.$queryRaw<
            Array<{ now: Date }>
          >`
            SELECT date_trunc(
              'milliseconds',
              clock_timestamp() AT TIME ZONE 'UTC'
            ) AS now
          `;

          const now = clocks[0]?.now;

          if (
            clocks.length !== 1
            || !(now instanceof Date)
            || !Number.isFinite(now.getTime())
          ) {
            throw new Error(
              'Authentication database clock unavailable.',
            );
          }

          if (
            !isContextActiveWithinLifetime(context, now)
            || context.revision !== contextProof.expectedRevision
            || predecessor.expectedContextRevision !== context.revision
            || successor.expectedContextRevision !== context.revision
            || predecessor.contextId !== context.id
            || successor.contextId !== context.id
            || predecessor.kind !== 'GOOGLE_LOGIN'
            || successor.kind !== 'GOOGLE_ENROLLMENT'
            || predecessor.successorOperationId !== successor.id
            || predecessor.id === successor.id
            || predecessor.recoveryCookieSlot !==
              predecessorProof.recoveryCookieSlot
            || successor.recoveryCookieSlot !==
              successorProof.recoveryCookieSlot
            || successor.status !== 'PREPARED'
            || successor.processingDeadlineAt !== null
            || predecessor.resolvedAt === null
            || predecessor.resolvedAt.getTime() !==
              successor.createdAt.getTime()
          ) {
            throw unavailable();
          }

          const predecessorStatus = classifyOperationStatus({
            ...predecessor,
            currentContextRevision: context.revision,
            requestedContextRevision: contextProof.expectedRevision,
            now,
          });

          const successorStatus = classifyOperationStatus({
            ...successor,
            currentContextRevision: context.revision,
            requestedContextRevision: contextProof.expectedRevision,
            now,
          });

          if (
            predecessorStatus !== 'HANDED_OFF'
            || successorStatus !== 'PENDING'
            || enrollments.length !== 1
            || !enrollment
            || enrollment.operationId !== successor.id
            || enrollment.consumedAt !== null
            || !this.credentials.isValidCookieSlot(
              enrollment.cookieSlot,
            )
            || enrollment.cookieSlot === context.cookieSlot
            || enrollment.cookieSlot === predecessor.recoveryCookieSlot
            || enrollment.cookieSlot === successor.recoveryCookieSlot
            || !(enrollment.createdAt instanceof Date)
            || !(enrollment.expiresAt instanceof Date)
            || !Number.isFinite(enrollment.createdAt.getTime())
            || !Number.isFinite(enrollment.expiresAt.getTime())
            || enrollment.createdAt.getTime() !==
              successor.createdAt.getTime()
            || enrollment.createdAt > now
            || enrollment.expiresAt <= now
            || enrollment.expiresAt > successor.expiresAt
            || enrollment.expiresAt.getTime()
              - enrollment.createdAt.getTime() !==
              GOOGLE_ENROLLMENT_SECRET_POLICY.ttlSeconds * 1000
          ) {
            throw unavailable();
          }

          return Object.freeze({
            verified: true as const,
            predecessorOperationId: predecessor.id,
            successorOperationId: successor.id,
            contextRevision: context.revision,
            operationExpiresAt: successor.expiresAt,
            enrollmentExpiresAt: enrollment.expiresAt,
            enrollmentSlot: enrollment.cookieSlot,
          });
        },
        SESSION_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Google enrollment verification unavailable.',
      );
    }
  }
}

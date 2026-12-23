import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma.service.js';

export class AuthSchemaReadinessError extends Error {
  constructor() {
    super('Authentication database schema is not ready.');
    this.name = 'AuthSchemaReadinessError';
  }
}

/**
 * Read-only authentication schema compatibility probe.
 *
 * Does not retrieve account records, apply migrations,
 * modify database state or expose underlying database errors.
 *
 * Application lifecycle wiring is deliberately separate.
 */
@Injectable()
export class AuthSchemaReadinessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertReady(): Promise<void> {
    try {
      await this.prisma.$queryRaw`
        SELECT
          "id",
          "fullName",
          "username",
          "usernameNormalized",
          "email",
          "passwordHash",
          "emailVerifiedAt",
          "createdAt",
          "updatedAt"
        FROM "User"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "userId",
          "refreshTokenHash",
          "expiresAt",
          "revokedAt",
          "lastUsedAt",
          "createdAt",
          "updatedAt",
          "browserContextId",
          "creationOperationId",
          "isContextAuthoritative",
          "authorityReleasedAtRevision",
          "refreshCookieSlot",
          "refreshGeneration"
        FROM "AuthSession"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "userId",
          "provider",
          "providerUserId",
          "createdAt",
          "updatedAt"
        FROM "AuthIdentity"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "userId",
          "tokenHash",
          "purpose",
          "expiresAt",
          "usedAt",
          "createdAt"
        FROM "AuthToken"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "sessionId",
          "tokenHash",
          "consumedAt",
          "refreshCookieSlot",
          "refreshGeneration",
          "rotationOperationId"
        FROM "AuthRefreshTokenHistory"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "key",
          "sequence",
          "createdAt",
          "updatedAt"
        FROM "AuthLoginThrottle"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "throttleKey",
          "status",
          "createdAt",
          "expiresAt",
          "failedAt",
          "failureSequence"
        FROM "AuthLoginAttempt"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "nonceHash",
          "browserBindingHash",
          "createdAt",
          "expiresAt",
          "consumedAt",
          "cookieSlot",
          "operationId",
          "consumptionOperationId",
          "consumptionGoogleSubject"
        FROM "AuthGoogleChallenge"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "tokenHash",
          "browserBindingHash",
          "subject",
          "email",
          "emailOwnership",
          "createdAt",
          "expiresAt",
          "consumedAt",
          "fullName",
          "cookieSlot",
          "operationId"
        FROM "AuthGoogleEnrollment"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "credentialHash",
          "cookieSlot",
          "status",
          "revision",
          "createdAt",
          "updatedAt",
          "expiresAt",
          "supersededAt"
        FROM "AuthBrowserContext"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT
          "id",
          "contextId",
          "kind",
          "status",
          "recoveryTokenHash",
          "recoveryCookieSlot",
          "expectedContextRevision",
          "userId",
          "sessionId",
          "createdAt",
          "updatedAt",
          "expiresAt",
          "processingDeadlineAt",
          "credentialConfirmedAt",
          "accountCommittedAt",
          "committedAt",
          "acknowledgedAt",
          "resolvedAt",
          "successorOperationId",
          "refreshOutcome"
        FROM "AuthOperation"
        WHERE FALSE
      `;

      await this.prisma.$queryRaw`
        SELECT "contextId", "requestId", "contextRevision", "kind", "status", "operationId", "createdAt", "cancelledAt"
        FROM "AuthPreparationRequest"
        WHERE FALSE
      `;
    } catch {
      throw new AuthSchemaReadinessError();
    }
  }
}

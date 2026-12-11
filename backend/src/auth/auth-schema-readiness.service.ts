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
  constructor(
    private readonly prisma: PrismaService,
  ) {}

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
          "updatedAt"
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
          "consumedAt"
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
          "consumedAt"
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
          "consumedAt"
        FROM "AuthGoogleEnrollment"
        WHERE FALSE
      `;
    } catch {
      throw new AuthSchemaReadinessError();
    }
  }
}

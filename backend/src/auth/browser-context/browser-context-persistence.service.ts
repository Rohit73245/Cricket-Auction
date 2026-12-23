import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from './browser-context-credential.service.js';

import {
  anonymousContextExpiry,
  isContextActiveWithinLifetime,
  isContextConfirmationEligible,
} from './browser-context-lifecycle.policy.js';

import type {
  BrowserContextLifecycleSnapshot,
} from './browser-context-lifecycle.policy.js';

interface LockedContext
  extends BrowserContextLifecycleSnapshot {
  readonly id: string;
  readonly credentialHash: string;
  readonly cookieSlot: string;
}

export interface PreparedBrowserContext {
  readonly id: string;
  readonly credential: string;
  readonly cookieSlot: string;
  readonly expiresAt: Date;
}

export interface ConfirmedBrowserContext {
  readonly id: string;
  readonly cookieSlot: string;
  readonly revision: bigint;
  readonly expiresAt: Date;
}

const TRANSACTION_OPTIONS = {
  isolationLevel: 'ReadCommitted',
  maxWait: 5000,
  timeout: 10000,
} as const;

@Injectable()
export class BrowserContextPersistenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials:
      BrowserContextCredentialService,
  ) {}

  private async databaseNow(
    tx: Prisma.TransactionClient,
  ): Promise<Date> {
    const rows = await tx.$queryRaw<
      Array<{ now: Date }>
    >`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`;

    const now = rows[0]?.now;

    if (
      rows.length !== 1 ||
      !(now instanceof Date) ||
      !Number.isFinite(now.getTime())
    ) {
      throw new Error(
        'Authentication database clock unavailable',
      );
    }

    return now;
  }

  async prepare(): Promise<PreparedBrowserContext> {
    const generated = this.credentials.generate();

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const createdAt = await this.databaseNow(tx);

      const expiresAt =
        anonymousContextExpiry(createdAt);

      const context =
        await tx.authBrowserContext.create({
          data: {
            credentialHash: generated.credentialHash,
            cookieSlot: generated.cookieSlot,
            status: 'PREPARED',
            revision: 0n,
            createdAt,
            expiresAt,
          },
          select: {
            id: true,
            cookieSlot: true,
            expiresAt: true,
          },
        });

      return {
        id: context.id,
        credential: generated.credential,
        cookieSlot: context.cookieSlot,
        expiresAt: context.expiresAt,
      };
    }, TRANSACTION_OPTIONS);
  }

  async confirm(
    cookieSlot: unknown,
    credential: unknown,
  ): Promise<ConfirmedBrowserContext> {
    if (
      !this.credentials.isValidCookieSlot(cookieSlot) ||
      !this.credentials.isValidCredential(credential)
    ) {
      throw new UnauthorizedException(
        'Invalid browser context',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SET LOCAL lock_timeout = '3s'
      `;

      const rows = await tx.$queryRaw<
        LockedContext[]
      >`
        SELECT
          id,
          "credentialHash",
          "cookieSlot",
          status,
          revision,
          "createdAt",
          "expiresAt"
        FROM "AuthBrowserContext"
        WHERE "cookieSlot" = ${cookieSlot}
        FOR UPDATE
      `;

      const context = rows[0];

      if (
        rows.length !== 1 ||
        !context ||
        context.cookieSlot !== cookieSlot ||
        !this.credentials.matchesCredential(
          credential,
          context.credentialHash,
        )
      ) {
        throw new UnauthorizedException(
          'Invalid browser context',
        );
      }

      const now = await this.databaseNow(tx);

      // A lost confirmation response may be reconciled
      // using the original verified context credential.
      // Never advance an already confirmed context.
      if (
        context.status === 'ACTIVE' &&
        context.revision === 1n &&
        isContextActiveWithinLifetime(context, now)
      ) {
        return {
          id: context.id,
          cookieSlot,
          revision: context.revision,
          expiresAt: context.expiresAt,
        };
      }

      if (
        !isContextConfirmationEligible(
          context,
          now,
        ) ||
        context.revision !== 0n
      ) {
        throw new ConflictException(
          'Browser context cannot be confirmed',
        );
      }

      const result =
        await tx.authBrowserContext.updateMany({
          where: {
            id: context.id,
            cookieSlot,
            status: 'PREPARED',
            revision: context.revision,
            expiresAt: { gt: now },
          },
          data: {
            status: 'ACTIVE',
            revision: { increment: 1n },
          },
        });

      if (result.count !== 1) {
        throw new ConflictException(
          'Browser context cannot be confirmed',
        );
      }

      return {
        id: context.id,
        cookieSlot,
        revision: context.revision + 1n,
        expiresAt: context.expiresAt,
      };
    }, TRANSACTION_OPTIONS);
  }
}

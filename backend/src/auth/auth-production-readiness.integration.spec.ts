import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test } from '@nestjs/testing';
import { SchedulerRegistry } from '@nestjs/schedule';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AppModule } from '../app.module.js';
import { PrismaService } from '../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../config/auth.config.js';

import {
  AuthSchemaReadinessError,
} from './auth-schema-readiness.service.js';

const TEST_AUTH_CONFIG = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const TABLES = [
  'User',
  'AuthSession',
  'AuthIdentity',
  'AuthToken',
  'AuthRefreshTokenHistory',
  'AuthLoginThrottle',
  'AuthLoginAttempt',
  'AuthGoogleChallenge',
  'AuthGoogleEnrollment',
  'AuthBrowserContext',
  'AuthOperation',
  'AuthPreparationRequest',
] as const;

const SAFE_MESSAGE =
  'Authentication database schema is not ready.';

const PRIVATE_DATABASE_ERROR =
  'PRIVATE_DATABASE_ERROR_MUST_NOT_ESCAPE';

function createPrismaMock(failureIndex: number) {
  const visited: string[] = [];
  const events: string[] = [];

  const forbidden = vi.fn(() => {
    throw new Error('Unexpected database operation.');
  });

  const prisma = {
    $connect: forbidden,
    $disconnect: vi.fn(async () => undefined),
    $transaction: forbidden,
    $executeRaw: forbidden,
    $queryRawUnsafe: forbidden,
    $executeRawUnsafe: forbidden,

    onModuleInit: vi.fn(async () => {
      events.push('prisma-initialized');
    }),

    onApplicationShutdown: vi.fn(async () => {
      events.push('prisma-shutdown');
    }),

    $queryRaw: vi.fn(async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      expect(events[0]).toBe('prisma-initialized');

      expect(strings.length).toBe(1);
      expect(values).toEqual([]);

      const sql = strings.join('').trim();

      expect(sql.startsWith('SELECT')).toBe(true);
      expect(sql.endsWith('WHERE FALSE')).toBe(true);

      const table = sql.match(/FROM "([^"]+)"/)?.[1];

      expect(table).toBe(TABLES[visited.length]);

      if (!table) {
        throw new Error('Unexpected readiness probe.');
      }

      const index = visited.length;

      visited.push(table);
      events.push(`probe:${table}`);

      if (index === failureIndex) {
        throw new Error(PRIVATE_DATABASE_ERROR);
      }

      return [];
    }),
  };

  return {
    prisma,
    visited,
    events,
    forbidden,
  };
}

describe('Production authentication readiness gate', () => {
  it.each(
    TABLES.map((table, index) => ({
      table,
      index,
    })),
  )(
    'rejects production initialization when $table is unavailable',
    async ({ index }) => {
      const {
        prisma,
        visited,
        events,
        forbidden,
      } = createPrismaMock(index);

      const context = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(AUTH_CONFIG)
        .useValue(TEST_AUTH_CONFIG)
        .overrideProvider(PrismaService)
        .useValue(prisma)
        .compile();

      const registry = context.get(SchedulerRegistry);

      let startupError: unknown;

      try {
        expect(registry.getCronJobs().size).toBe(0);
        expect(registry.getIntervals()).toEqual([]);

        try {
          await context.init();
        } catch (error) {
          startupError = error;
        }

        expect(startupError)
          .toBeInstanceOf(AuthSchemaReadinessError);

        expect(startupError)
          .toMatchObject({
            name: 'AuthSchemaReadinessError',
            message: SAFE_MESSAGE,
          });

        const error = startupError as Error;

        expect(error.message)
          .not.toContain(PRIVATE_DATABASE_ERROR);

        expect(error.stack ?? '')
          .not.toContain(PRIVATE_DATABASE_ERROR);

        expect(error.cause).toBeUndefined();

        expect(visited)
          .toEqual(TABLES.slice(0, index + 1));

        expect(prisma.$queryRaw)
          .toHaveBeenCalledTimes(index + 1);

        expect(prisma.onModuleInit)
          .toHaveBeenCalledTimes(1);

        expect(events[0])
          .toBe('prisma-initialized');

        expect(registry.getCronJobs().size).toBe(0);
        expect(registry.getIntervals()).toEqual([]);
        expect(registry.getTimeouts()).toEqual([]);

        expect(forbidden).not.toHaveBeenCalled();

        expect(
          context.get(PrismaService, { each: true }),
        ).toEqual([prisma]);
      } finally {
        try {
          await context.close();
        } catch (error) {
          // Nest may propagate its failed initialization
          // promise during close. No real database or
          // network resources exist in this fixture.
          if (error !== startupError) {
            throw error;
          }
        }
      }

      expect(registry.getCronJobs().size).toBe(0);
      expect(registry.getIntervals()).toEqual([]);
      expect(registry.getTimeouts()).toEqual([]);

      expect(forbidden).not.toHaveBeenCalled();
    },
  );
});

import 'reflect-metadata';

import {
  Injectable,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaModule } from '../prisma.module.js';
import { PrismaService } from '../prisma.service.js';

import {
  AuthSchemaReadinessError,
  AuthSchemaReadinessService,
} from './auth-schema-readiness.service.js';

import {
  AuthSchemaReadinessLifecycle,
} from './auth-schema-readiness.lifecycle.js';

import {
  AuthSchemaReadinessModule,
} from './auth-schema-readiness.module.js';

const EXPECTED_TABLES = [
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
];

@Injectable()
class BootstrapObserver
  implements OnApplicationBootstrap
{
  readonly onApplicationBootstrap = vi.fn();
}

@Module({
  imports: [
    PrismaModule,
    AuthSchemaReadinessModule,
  ],
  providers: [BootstrapObserver],
})
class ReadinessTestModule {}

const activeModules = new Set<TestingModule>();

async function createFixture() {
  const events: string[] = [];

  const prisma = {
    onModuleInit: vi.fn(async () => {
      events.push('prisma:init');
    }),

    onApplicationShutdown: vi.fn(async () => {
      events.push('prisma:shutdown');
    }),

    $queryRaw: vi.fn(
      async (
        strings: TemplateStringsArray,
        ..._values: unknown[]
      ): Promise<unknown[]> => {
        const sql = strings.join('');

        const table =
          sql.match(/FROM "([^"]+)"/)?.[1];

        events.push(`probe:${table}`);

        return [];
      },
    ),
  };

  const moduleRef = await Test
    .createTestingModule({
      imports: [ReadinessTestModule],
    })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();

  activeModules.add(moduleRef);

  const observer = moduleRef.get(BootstrapObserver);

  observer.onApplicationBootstrap
    .mockImplementation(() => {
      events.push('application:bootstrap');
    });

  return {
    moduleRef,
    prisma,
    observer,
    events,
  };
}

async function closeModule(
  moduleRef: TestingModule,
): Promise<void> {
  await moduleRef.close();

  activeModules.delete(moduleRef);
}

afterEach(async () => {
  try {
    for (const moduleRef of activeModules) {
      await closeModule(moduleRef);
    }
  } finally {
    vi.restoreAllMocks();
  }
});

describe(
  'Authentication schema readiness lifecycle integration',
  () => {
    it('resolves both readiness providers through NestJS DI', async () => {
      const { moduleRef } = await createFixture();

      expect(
        moduleRef.get(AuthSchemaReadinessService),
      ).toBeInstanceOf(AuthSchemaReadinessService);

      expect(
        moduleRef.get(AuthSchemaReadinessLifecycle),
      ).toBeInstanceOf(AuthSchemaReadinessLifecycle);
    });

    it('reuses the shared Prisma provider', async () => {
      const { moduleRef, prisma } =
        await createFixture();

      const fromPrismaModule = moduleRef
        .select(PrismaModule)
        .get(PrismaService, { strict: true });

      expect(fromPrismaModule).toBe(prisma);

      expect(
        moduleRef.get(PrismaService),
      ).toBe(prisma);

      await moduleRef.init();

      expect(prisma.onModuleInit)
        .toHaveBeenCalledTimes(1);

      expect(prisma.$queryRaw)
        .toHaveBeenCalledTimes(EXPECTED_TABLES.length);
    });

    it('initializes Prisma before the first readiness probe', async () => {
      const { moduleRef, events } =
        await createFixture();

      await moduleRef.init();

      expect(events[0]).toBe('prisma:init');
      expect(events[1]).toBe('probe:User');
    });

    it('finishes all probes before application bootstrap', async () => {
      const { moduleRef, events } =
        await createFixture();

      await moduleRef.init();

      expect(events).toEqual([
        'prisma:init',
        ...EXPECTED_TABLES.map(
          (table) => `probe:${table}`,
        ),
        'application:bootstrap',
      ]);
    });

    it('successfully initializes a ready application', async () => {
      const {
        moduleRef,
        prisma,
        observer,
      } = await createFixture();

      await expect(
        moduleRef.init(),
      ).resolves.toBe(moduleRef);

      expect(prisma.$queryRaw)
        .toHaveBeenCalledTimes(EXPECTED_TABLES.length);

      expect(observer.onApplicationBootstrap)
        .toHaveBeenCalledTimes(1);
    });

    it('awaits an unresolved readiness probe before bootstrap', async () => {
      const {
        moduleRef,
        prisma,
        observer,
      } = await createFixture();

      let releaseProbe!: (
        value: unknown[],
      ) => void;

      let markProbeStarted!: () => void;

      const probeStarted = new Promise<void>(
        (resolve) => {
          markProbeStarted = resolve;
        },
      );

      const pendingProbe = new Promise<unknown[]>(
        (resolve) => {
          releaseProbe = resolve;
        },
      );

      prisma.$queryRaw.mockImplementationOnce(
        async () => {
          markProbeStarted();
          return pendingProbe;
        },
      );

      const initialization = moduleRef.init();

      try {
        await probeStarted;

        expect(prisma.$queryRaw)
          .toHaveBeenCalledTimes(1);

        expect(observer.onApplicationBootstrap)
          .not.toHaveBeenCalled();
      } finally {
        releaseProbe([]);
        await initialization;
      }

      expect(prisma.$queryRaw)
        .toHaveBeenCalledTimes(EXPECTED_TABLES.length);

      expect(observer.onApplicationBootstrap)
        .toHaveBeenCalledTimes(1);
    });

    EXPECTED_TABLES.forEach((table, index) => {
      it(`rejects initialization when ${table} is unavailable`, async () => {
        const {
          moduleRef,
          prisma,
          observer,
        } = await createFixture();

        for (let i = 0; i < index; i++) {
          prisma.$queryRaw
            .mockResolvedValueOnce([]);
        }

        prisma.$queryRaw.mockRejectedValueOnce(
          new Error('Sensitive database details'),
        );

        await expect(
          moduleRef.init(),
        ).rejects.toBeInstanceOf(
          AuthSchemaReadinessError,
        );

        expect(prisma.$queryRaw)
          .toHaveBeenCalledTimes(index + 1);

        expect(observer.onApplicationBootstrap)
          .not.toHaveBeenCalled();
      });
    });

    it('propagates only the sanitized readiness error', async () => {
      const { moduleRef, prisma } =
        await createFixture();

      prisma.$queryRaw.mockRejectedValueOnce({
        code: '42P01',
        message: 'Private database information',
        meta: {
          password: 'synthetic-test-secret',
        },
      });

      const error: unknown = await moduleRef
        .init()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(
        AuthSchemaReadinessError,
      );

      expect(error).toMatchObject({
        name: 'AuthSchemaReadinessError',
        message:
          'Authentication database schema is not ready.',
      });

      expect(error).not.toHaveProperty('cause');
      expect(error).not.toHaveProperty('code');
      expect(error).not.toHaveProperty('meta');
    });

    it('prevents application bootstrap after a readiness failure', async () => {
      const {
        moduleRef,
        prisma,
        observer,
        events,
      } = await createFixture();

      prisma.$queryRaw.mockRejectedValueOnce(
        new Error('Unavailable schema'),
      );

      await expect(
        moduleRef.init(),
      ).rejects.toBeInstanceOf(
        AuthSchemaReadinessError,
      );

      expect(observer.onApplicationBootstrap)
        .not.toHaveBeenCalled();

      expect(events)
        .not.toContain('application:bootstrap');
    });

    it('shuts down the shared Prisma provider after successful initialization', async () => {
      const {
        moduleRef,
        prisma,
        events,
      } = await createFixture();

      await moduleRef.init();

      await closeModule(moduleRef);

      expect(prisma.onApplicationShutdown)
        .toHaveBeenCalledTimes(1);

      expect(events[events.length - 1])
        .toBe('prisma:shutdown');
    });

    it('allows explicit cleanup after failed initialization', async () => {
      const {
        moduleRef,
        prisma,
        observer,
      } = await createFixture();

      prisma.$queryRaw.mockRejectedValueOnce(
        new Error('Unavailable schema'),
      );

      await expect(
        moduleRef.init(),
      ).rejects.toBeInstanceOf(
        AuthSchemaReadinessError,
      );

      await closeModule(moduleRef);

      expect(prisma.onApplicationShutdown)
        .toHaveBeenCalledTimes(1);

      expect(observer.onApplicationBootstrap)
        .not.toHaveBeenCalled();
    });
  },
);

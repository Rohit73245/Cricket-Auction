import 'reflect-metadata';

import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  copyFileSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const backend = fileURLToPath(
  new URL('../../../', import.meta.url),
);

const fixture = String.raw`
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeSync } from 'node:fs';
import { Test } from '@nestjs/testing';
import { SchedulerRegistry } from '@nestjs/schedule';

import { AppModule } from '../../app.module.js';
import { GoogleChallengeCleanupService } from '../google/google-challenge-cleanup.service.js';
import { GoogleEnrollmentCleanupService } from '../google/google-enrollment-cleanup.service.js';
import { PrismaService } from '../../prisma.service.js';
import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import { parseAuthConfig } from '../../config/auth.config.js';
import { AuthModule } from '../auth.module.js';
import { AuctionsModule } from '../../auctions/auctions.module.js';
import { AuctionsService } from '../../auctions/auctions.service.js';

import {
  PasswordOperationQueueService,
} from '../password/password-operation-queue.service.js';

import {
  PASSWORD_HASH_POLICY,
} from '../password/password-hash.policy.js';

import {
  AccountLoginRateLimitModule,
} from './account-login-rate-limit.module.js';

import {
  AccountLoginCleanupService,
} from './account-login-cleanup.service.js';

import {
  AccountLoginCleanupScheduler,
  ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
} from './account-login-cleanup.scheduler.js';

const emit = (event: string) => {
  writeSync(1, 'SIGNAL_TEST:' + event + '\n');
};

const result = Object.freeze({
  discoveredCandidates: 0,
  processedAccounts: 0,
  skippedAccounts: 0,
  failedAccounts: 0,
  deletedAttempts: 0,
});

const config = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const expectedReadinessTables = [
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

const readinessTables: string[] = [];

let databaseCalls = 0;
let disconnects = 0;
let cleanupCalls = 0;
let cleanupSettled = false;
let queueSettled = false;
let waitingRejected = false;
let activePasswords = 0;
let completedPasswords = 0;

let registry: SchedulerRegistry;

const forbidden = () => {
  databaseCalls++;
  throw new Error('Unexpected database operation.');
};

const prisma = {
  $connect: forbidden,
  $transaction: forbidden,
  async $queryRaw(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) {
    const sql = strings.join('').trim();
    const table = sql.match(/FROM "([^"]+)"/)?.[1];

    assert.equal(strings.length, 1);
    assert.equal(values.length, 0);
    assert.ok(sql.startsWith('SELECT'));
    assert.ok(sql.endsWith('WHERE FALSE'));

    assert.equal(
      table,
      expectedReadinessTables[readinessTables.length],
    );

    assert.ok(table);
    readinessTables.push(table);

    return [];
  },
  $executeRaw: forbidden,
  $queryRawUnsafe: forbidden,
  $executeRawUnsafe: forbidden,
  onModuleInit() {},
  async $disconnect() {
    assert.equal(databaseCalls, 0);

    assert.deepEqual(
      readinessTables,
      expectedReadinessTables,
    );
    assert.equal(cleanupSettled, true);
    assert.equal(queueSettled, true);
    assert.equal(waitingRejected, true);
    assert.equal(
      completedPasswords,
      PASSWORD_HASH_POLICY.maxConcurrentOperations,
    );
    assert.equal(registry.getCronJobs().size, 0);
    assert.deepEqual(registry.getIntervals(), []);
    assert.equal(cleanupCalls, 1);
    assert.equal(++disconnects, 1);
    emit('PRISMA_DISCONNECTED');
  },
  async onApplicationShutdown(signal?: string) {
    assert.equal(signal, 'SIGTERM');
    await Reflect.apply(
      PrismaService.prototype.onApplicationShutdown,
      prisma,
      [],
    );
  },
};

let releaseCleanup!: () => void;
let releasePasswords!: () => void;

const cleanupGate = new Promise<void>(resolve => {
  releaseCleanup = resolve;
});

const passwordGate = new Promise<void>(resolve => {
  releasePasswords = resolve;
});

let notifyCleanupStarted!: () => void;

const cleanupStarted = new Promise<void>(resolve => {
  notifyCleanupStarted = resolve;
});

async function main() {
  const context = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(AUTH_CONFIG)
    .useValue(config)
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(AccountLoginCleanupService)
    .useValue({
      async cleanupExpiredAttempts(signal?: AbortSignal) {
        assert.equal(++cleanupCalls, 1);
        assert.ok(signal);
        assert.equal(signal.aborted, false);

        signal.addEventListener('abort', () => {
          emit('CLEANUP_ABORTED');
          setTimeout(releaseCleanup, 100);
        }, { once: true });

        notifyCleanupStarted();

        await cleanupGate;

        assert.equal(signal.aborted, true);
        cleanupSettled = true;
        emit('CLEANUP_SETTLED');

        return result;
      },
    })
    .overrideProvider(GoogleChallengeCleanupService)
    .useValue({
      async cleanupExpiredChallenges() {
        throw new Error('Unexpected Google cleanup execution.');
      },
    })
    .overrideProvider(GoogleEnrollmentCleanupService)
    .useValue({
      async cleanupExpiredEnrollments() {
        throw new Error('Unexpected Google cleanup execution.');
      },
    })
    .compile();

  const auction = context
    .select(AuctionsModule)
    .get(AuctionsService, { strict: true });

  auction.processExpiredBiddingTimers = async () => {};
  auction.processExpiredPreparationTimers = async () => {};

  registry = context.get(SchedulerRegistry);

  const scheduler = context
    .select(AccountLoginRateLimitModule)
    .get(AccountLoginCleanupScheduler, { strict: true });

  const queue = context
    .select(AuthModule)
    .get(PasswordOperationQueueService, { strict: true });

  const originalQueueDestroy = queue.onModuleDestroy.bind(queue);

  queue.onModuleDestroy = async () => {
    const pending = originalQueueDestroy();

    emit('PASSWORD_QUEUE_CLOSING');

    await assert.rejects(
      queue.run(() => {
        throw new Error('New password operation executed.');
      }),
      (error: any) => error.getStatus?.() === 503,
    );

    emit('NEW_PASSWORD_OPERATION_REJECTED');

    setTimeout(releasePasswords, 100);

    await pending;

    assert.equal(
      completedPasswords,
      PASSWORD_HASH_POLICY.maxConcurrentOperations,
    );

    queueSettled = true;
    emit('PASSWORD_QUEUE_SETTLED');
  };

  const originalCleanupDestroy =
    scheduler.onModuleDestroy.bind(scheduler);

  scheduler.onModuleDestroy = async () => {
    const pending = originalCleanupDestroy();

    await scheduler.runCleanup();

    assert.equal(cleanupCalls, 1);
    emit('NEW_CLEANUP_REJECTED');

    await pending;
  };

  context.enableShutdownHooks(['SIGTERM']);

  await context.init();

  assert.equal(registry.getCronJobs().size, 1);
  assert.deepEqual(registry.getIntervals().sort(), [
    ACCOUNT_LOGIN_CLEANUP_INTERVAL_NAME,
    'google-auth-expired-challenge-cleanup',
    'google-auth-expired-enrollment-cleanup',
  ].sort());

  assert.deepEqual(
    readinessTables,
    expectedReadinessTables,
  );

  assert.deepEqual(
    context.get(PrismaService, { each: true }),
    [prisma],
  );

  const active = Array.from(
    { length: PASSWORD_HASH_POLICY.maxConcurrentOperations },
    () => queue.run(async () => {
      activePasswords++;
      await passwordGate;
      completedPasswords++;
    }),
  );

  const waiting = queue.run(() => {
    throw new Error('Waiting password operation executed.');
  }).then(
    () => {
      throw new Error('Waiting operation unexpectedly succeeded.');
    },
    (error: any) => {
      assert.equal(error.getStatus?.(), 503);
      waitingRejected = true;
      emit('WAITING_PASSWORD_OPERATION_REJECTED');
    },
  );

  void Promise.all([...active, waiting]).catch(error => {
    console.error(error);
    process.exit(1);
  });

  void scheduler.runCleanup();

  await cleanupStarted;

  assert.equal(
    activePasswords,
    PASSWORD_HASH_POLICY.maxConcurrentOperations,
  );

  emit('READY');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
`;

describe('Actual SIGTERM graceful shutdown', () => {
  it('drains cleanup and password operations before Prisma disconnect', async () => {
    const directory = mkdtempSync(join(backend, '.signal-test-'));

    const fixturePath = join(directory, 'signal-fixture.ts');


    const fixtureBase = join(backend, 'src/auth/rate-limit');

    const absoluteFixture = fixture.replace(
      /from '(\.{1,2}\/[^']+)'/g,
      (_, path: string) =>
        "from '" + relative(directory, join(fixtureBase, path)) + "'",
    );

    writeFileSync(fixturePath, absoluteFixture);

    const configPath = join(directory, 'tsconfig.json');
    const output = join(directory, 'compiled');

    writeFileSync(configPath, JSON.stringify({
      extends: join(backend, 'tsconfig.json'),
      compilerOptions: {
        noEmit: false,
        incremental: false,
        composite: false,
        declaration: false,
        sourceMap: false,
        rootDir: backend,
        outDir: output,
        types: ['node'],
        typeRoots: [join(backend, 'node_modules/@types')],
      },
      files: [fixturePath],
      include: [],
      exclude: [],
    }));

    const compiled = spawnSync(
      join(backend, 'node_modules/.bin/tsc'),
      ['-p', configPath],
      { cwd: backend, encoding: 'utf8', timeout: 60000 },
    );

    if (compiled.status !== 0) {
      rmSync(directory, { recursive: true, force: true });
      throw new Error(
        'Child fixture compilation failed:\n'
        + compiled.stdout + '\n' + compiled.stderr,
      );
    }

    const compiledFixture = join(
      output,
      relative(backend, directory),
      'signal-fixture.js',
    );

    // Preserve the real production loader's relative asset layout.
    // compiled/src/data/historical-teams.js resolves ../../../shared
    // to the isolated fixture directory's shared folder.
    try {
      const sourceDataset = join(
        backend, '..', 'shared', 'historical-teams.json',
      );

      const temporaryShared = join(directory, 'shared');

      const temporaryDataset = join(
        temporaryShared, 'historical-teams.json',
      );

      const compiledLoader = join(
        output, 'src', 'data', 'historical-teams.js',
      );

      expect(existsSync(compiledFixture)).toBe(true);
      expect(existsSync(compiledLoader)).toBe(true);
      expect(existsSync(sourceDataset)).toBe(true);

      mkdirSync(temporaryShared);

      copyFileSync(sourceDataset, temporaryDataset);

      expect(readFileSync(temporaryDataset)).toEqual(
        readFileSync(sourceDataset),
      );

      const resolvedDataset = join(
        output, 'src', 'data',
        '../../../shared/historical-teams.json',
      );

      expect(resolvedDataset).toBe(temporaryDataset);
      expect(existsSync(resolvedDataset)).toBe(true);

      console.log('FIXTURE_ASSET:VERIFIED');
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }

    const env = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://invalid:invalid@127.0.0.1:1/invalid',
      DIRECT_URL: 'postgresql://invalid:invalid@127.0.0.1:1/invalid',
    };

    const child = spawn(
      process.execPath,
      [compiledFixture],
      { cwd: backend, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stdout = '';
    let stderr = '';
    let sent = false;

    try {
      const outcome = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolve, reject) => {
        const watchdog = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(
            'Child shutdown timed out.\n' + stdout + '\n' + stderr,
          ));
        }, 15000);

        child.stdout.on('data', chunk => {
          stdout += chunk.toString();

          if (!sent && stdout.includes('SIGNAL_TEST:READY\n')) {
            sent = true;
            child.kill('SIGTERM');
          }
        });

        child.stderr.on('data', chunk => {
          stderr += chunk.toString();
        });

        child.once('error', error => {
          clearTimeout(watchdog);
          reject(error);
        });

        child.once('close', (code, signal) => {
          clearTimeout(watchdog);
          resolve({ code, signal });
        });
      });

      console.log(stdout);

      if (stderr) console.error(stderr);

      expect(sent).toBe(true);
      expect(outcome).toEqual({
        code: null,
        signal: 'SIGTERM',
      });

      const events = stdout.split('\n')
        .filter(line => line.startsWith('SIGNAL_TEST:'))
        .map(line => line.slice('SIGNAL_TEST:'.length));

      const expected = [
        'READY',
        'CLEANUP_ABORTED',
        'NEW_CLEANUP_REJECTED',
        'CLEANUP_SETTLED',
        'PASSWORD_QUEUE_CLOSING',
        'WAITING_PASSWORD_OPERATION_REJECTED',
        'NEW_PASSWORD_OPERATION_REJECTED',
        'PASSWORD_QUEUE_SETTLED',
        'PRISMA_DISCONNECTED',
      ];

      expect([...events].sort()).toEqual([...expected].sort());

      expect(events[0]).toBe('READY');

      expect(events.at(-1)).toBe('PRISMA_DISCONNECTED');

      expect(events.indexOf('CLEANUP_ABORTED'))
        .toBeLessThan(events.indexOf('CLEANUP_SETTLED'));

      expect(events.indexOf('PASSWORD_QUEUE_CLOSING'))
        .toBeLessThan(events.indexOf('PASSWORD_QUEUE_SETTLED'));
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }

      rmSync(directory, { recursive: true, force: true });
    }
  }, 90000);
});

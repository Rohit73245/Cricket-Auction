import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import { AuthModule } from '../auth.module.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  PasswordOperationQueueService,
} from '../password/password-operation-queue.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  AuthWorkflowModule,
} from './auth-workflow.module.js';

import {
  RegistrationWorkflowService,
} from './registration-workflow.service.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

const PASSWORD = ' SyntheticNativePassword45 ';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

function forbiddenOperation() {
  return vi.fn(() => {
    throw new Error('Unexpected database operation');
  });
}

function createPrismaMock() {
  return {
    $connect: forbiddenOperation(),
    $disconnect: forbiddenOperation(),
    $queryRaw: forbiddenOperation(),
    $executeRaw: forbiddenOperation(),
    $transaction: forbiddenOperation(),

    user: {
      findUnique: forbiddenOperation(),
      create: forbiddenOperation(),
      update: forbiddenOperation(),
      delete: forbiddenOperation(),
    },

    authSession: {
      create: forbiddenOperation(),
      update: forbiddenOperation(),
    },

    authToken: {
      create: forbiddenOperation(),
    },

    authIdentity: {
      create: forbiddenOperation(),
    },

    authRefreshTokenHistory: {
      create: forbiddenOperation(),
    },
  };
}

function assertNoDatabaseOperations(
  value: object,
): void {
  for (const operation of Object.values(value)) {
    if (typeof operation === 'function') {
      expect(operation).not.toHaveBeenCalled();
    } else if (operation && typeof operation === 'object') {
      assertNoDatabaseOperations(operation);
    }
  }
}

describe('Dummy password verification runtime integration', () => {
  let context: TestingModule | undefined;

  let prisma: ReturnType<typeof createPrismaMock>;

  let dummy: DummyPasswordVerificationService;
  let passwords: PasswordHashService;
  let queue: PasswordOperationQueueService;

  beforeEach(async () => {
    prisma = createPrismaMock();

    const config = parseAuthConfig({
      NODE_ENV: 'test',
      AUTH_JWT_SECRET: randomBytes(64).toString('hex'),
    });

    context = await Test.createTestingModule({
      imports: [AuthWorkflowModule],
    })
      .overrideProvider(AUTH_CONFIG)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    await context.init();

    dummy = context.select(AuthWorkflowModule).get(
      DummyPasswordVerificationService,
      { strict: true },
    );

    passwords = context.select(AuthModule).get(
      PasswordHashService,
      { strict: true },
    );

    queue = context.select(AuthModule).get(
      PasswordOperationQueueService,
      { strict: true },
    );
  });

  afterEach(async () => {
    try {
      await context?.close();
      assertNoDatabaseOperations(prisma);
    } finally {
      context = undefined;
      vi.restoreAllMocks();
    }
  });

  it('resolves the registered internal dummy provider', () => {
    expect(dummy).toBeInstanceOf(
      DummyPasswordVerificationService,
    );

    expect(passwords).toBeInstanceOf(
      PasswordHashService,
    );

    expect(queue).toBeInstanceOf(
      PasswordOperationQueueService,
    );
  });

  it('reuses the existing password service and operation queue', async () => {
    const verify = vi.spyOn(passwords, 'verifyPassword');
    const run = vi.spyOn(queue, 'run');

    await expect(dummy.verify(PASSWORD))
      .resolves.toBeUndefined();

    expect(verify).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);

    expect(verify.mock.calls[0][0]).toBe(PASSWORD);
    expect(
      isSupportedPasswordHash(verify.mock.calls[0][1]),
    ).toBe(true);
  });

  it('completes genuine native Argon2id verification', async () => {
    const verify = vi.spyOn(passwords, 'verifyPassword');

    await expect(dummy.verify(PASSWORD))
      .resolves.toBeUndefined();

    expect(verify).toHaveBeenCalledTimes(1);

    const nativeResult = verify.mock.results[0];

    expect(nativeResult.type).toBe('return');

    await expect(nativeResult.value)
      .resolves.toBe(false);
  });

  it('reuses the fixed supported hash without generating a new hash', async () => {
    const verify = vi.spyOn(passwords, 'verifyPassword');
    const hash = vi.spyOn(passwords, 'hashPassword');
    const rehash = vi.spyOn(passwords, 'needsRehash');

    await dummy.verify(PASSWORD);
    await dummy.verify('OtherSyntheticPassword45');

    expect(verify).toHaveBeenCalledTimes(2);

    expect(verify.mock.calls[0][1])
      .toBe(verify.mock.calls[1][1]);

    expect(
      isSupportedPasswordHash(verify.mock.calls[0][1]),
    ).toBe(true);

    expect(hash).not.toHaveBeenCalled();
    expect(rehash).not.toHaveBeenCalled();
  });

  it('completes concurrent requests through the shared queue', async () => {
    const run = vi.spyOn(queue, 'run');

    const results = await Promise.all([
      dummy.verify(PASSWORD),
      dummy.verify('SecondSyntheticPassword45'),
      dummy.verify('ThirdSyntheticPassword45'),
    ]);

    expect(results).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    expect(run).toHaveBeenCalledTimes(3);
  });

  it('preserves Unicode and whitespace during native verification', async () => {
    const verify = vi.spyOn(passwords, 'verifyPassword');
    const run = vi.spyOn(queue, 'run');

    const password = ' सुरक्षित🔐Password45 ';

    await expect(dummy.verify(password))
      .resolves.toBeUndefined();

    expect(verify.mock.calls[0][0]).toBe(password);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('sanitizes a queue infrastructure rejection', async () => {
    const run = vi.spyOn(queue, 'run');

    run.mockRejectedValueOnce(
      new Error('Synthetic private queue diagnostic'),
    );

    const error = await dummy.verify(PASSWORD).then(
      () => {
        throw new Error('Expected dummy verification failure');
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    const unavailable = error as ServiceUnavailableException;

    expect(unavailable.getStatus()).toBe(503);
    expect(unavailable.message).toBe(UNAVAILABLE);

    expect(JSON.stringify(unavailable.getResponse()))
      .not.toContain('Synthetic private queue diagnostic');

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('recovers after a temporary queue failure', async () => {
    const run = vi.spyOn(queue, 'run');

    run.mockRejectedValueOnce(
      new Error('Synthetic temporary failure'),
    );

    await expect(dummy.verify(PASSWORD))
      .rejects.toThrow(UNAVAILABLE);

    await expect(dummy.verify(PASSWORD))
      .resolves.toBeUndefined();

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('preserves registration provider availability', async () => {
    const registration = context!
      .select(AuthWorkflowModule)
      .get(
        RegistrationWorkflowService,
        { strict: true },
      );

    const register = vi.spyOn(registration, 'register');

    await dummy.verify(PASSWORD);

    expect(registration).toBeInstanceOf(
      RegistrationWorkflowService,
    );

    expect(register).not.toHaveBeenCalled();

    expect(
      context!.select(AuthWorkflowModule).get(
        RegistrationWorkflowService,
        { strict: true },
      ),
    ).toBe(registration);
  });
});

import 'reflect-metadata';

import {
  Injectable,
  Module,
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

import { randomBytes } from 'node:crypto';

import { AuthModule } from '../auth.module.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  AuthOriginGuard,
} from '../http/auth-origin.guard.js';

import {
  AuthRateLimitGuard,
} from '../rate-limit/auth-rate-limit.guard.js';

import {
  PasswordHashService,
} from './password-hash.service.js';

import {
  PasswordOperationQueueService,
} from './password-operation-queue.service.js';

import {
  isSupportedPasswordHash,
} from './password-hash.policy.js';

const config = parseAuthConfig({
  NODE_ENV: 'test',
  FRONTEND_URL: 'http://localhost:4200',
  AUTH_JWT_SECRET:
    randomBytes(64).toString('hex'),
  AUTH_COOKIE_SECURE: 'false',
});

const password = ' SyntheticModulePassword123! ';

@Injectable()
class RegistrationConsumer {
  constructor(
    readonly passwords: PasswordHashService,
  ) {}
}

@Injectable()
class LoginConsumer {
  constructor(
    readonly passwords: PasswordHashService,
  ) {}
}

@Injectable()
class ResetConsumer {
  constructor(
    readonly passwords: PasswordHashService,
  ) {}
}

@Module({
  imports: [AuthModule],
  providers: [
    RegistrationConsumer,
    LoginConsumer,
    ResetConsumer,
  ],
})
class ConsumerModule {}

@Injectable()
class InvalidQueueConsumer {
  constructor(
    readonly queue: PasswordOperationQueueService,
  ) {}
}

@Module({
  imports: [AuthModule],
  providers: [InvalidQueueConsumer],
})
class InvalidConsumerModule {}

async function createModule(): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [ConsumerModule],
  })
    .overrideProvider(AUTH_CONFIG)
    .useValue(config)
    .compile();
}

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>(yes => {
    resolve = yes;
  });

  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

describe('Password module integration', () => {
  let module: TestingModule;

  let closed: boolean;

  beforeEach(async () => {
    module = await createModule();

    closed = false;

    await module.init();
  });

  afterEach(async () => {
    if (!closed) {
      await module.close();
    }

    vi.restoreAllMocks();
  });

  it('registers PasswordHashService', () => {
    expect(
      module.get(PasswordHashService),
    ).toBeInstanceOf(PasswordHashService);
  });

  it('registers the internal password queue', () => {
    expect(
      module.get(PasswordOperationQueueService),
    ).toBeInstanceOf(
      PasswordOperationQueueService,
    );
  });

  it('preserves existing authentication providers', () => {
    expect(
      module.get(AccessTokenService),
    ).toBeInstanceOf(AccessTokenService);

    expect(
      module.get(RefreshCookieService),
    ).toBeInstanceOf(RefreshCookieService);

    expect(
      module.get(AuthOriginGuard),
    ).toBeInstanceOf(AuthOriginGuard);

    expect(
      module.get(AuthRateLimitGuard),
    ).toBeInstanceOf(AuthRateLimitGuard);
  });

  it('exports one shared password service to consumers', () => {
    const service =
      module.get(PasswordHashService);

    expect(
      module.get(RegistrationConsumer).passwords,
    ).toBe(service);

    expect(
      module.get(LoginConsumer).passwords,
    ).toBe(service);

    expect(
      module.get(ResetConsumer).passwords,
    ).toBe(service);
  });

  it('keeps the queue private to AuthModule', async () => {
    await expect(
      Test.createTestingModule({
        imports: [InvalidConsumerModule],
      })
        .overrideProvider(AUTH_CONFIG)
        .useValue(config)
        .compile(),
    ).rejects.toThrow(
      /PasswordOperationQueueService/,
    );
  });

  it('uses one queue for hashing and verification', async () => {
    const queue =
      module.get(PasswordOperationQueueService);

    const run = vi.spyOn(queue, 'run');

    const registration =
      module.get(RegistrationConsumer);

    const login =
      module.get(LoginConsumer);

    const reset =
      module.get(ResetConsumer);

    const hash =
      await registration.passwords
        .hashPassword(password);

    expect(
      isSupportedPasswordHash(hash),
    ).toBe(true);

    await expect(
      login.passwords.verifyPassword(
        password,
        hash,
      ),
    ).resolves.toBe(true);

    const replacement =
      await reset.passwords.hashPassword(
        'SyntheticReplacement123!',
      );

    expect(
      isSupportedPasswordHash(replacement),
    ).toBe(true);

    expect(run).toHaveBeenCalledTimes(3);
  }, 15000);

  it('shares queue saturation across consumers', async () => {
    const queue =
      module.get(PasswordOperationQueueService);

    const blocker = deferred<number>();

    const operations = Array.from(
      { length: 22 },
      () => queue.run(() => blocker.promise),
    );

    try {
      const registration =
        module.get(RegistrationConsumer);

      const login =
        module.get(LoginConsumer);

      const reset =
        module.get(ResetConsumer);

      const hash =
        '$argon2id$v=19$m=65536,t=3,p=1$' +
        Buffer.alloc(16, 7)
          .toString('base64')
          .replace(/=+$/, '') +
        '$' +
        Buffer.alloc(32, 9)
          .toString('base64')
          .replace(/=+$/, '');

      const attempts = await Promise.allSettled([
        registration.passwords.hashPassword(
          password,
        ),
        login.passwords.verifyPassword(
          password,
          hash,
        ),
        reset.passwords.hashPassword(
          password,
        ),
      ]);

      for (const result of attempts) {
        expect(result.status).toBe('rejected');

        if (result.status === 'rejected') {
          expect(result.reason).toBeInstanceOf(
            ServiceUnavailableException,
          );

          expect(result.reason.getStatus())
            .toBe(503);
        }
      }
    } finally {
      blocker.resolve(1);

      await Promise.all(operations);
    }
  });

  it('invokes queue shutdown automatically', async () => {
    const queue =
      module.get(PasswordOperationQueueService);

    const destroy = vi.spyOn(
      queue,
      'onModuleDestroy',
    );

    await module.close();

    closed = true;

    expect(destroy).toHaveBeenCalledTimes(1);

    await expect(
      queue.run(() => 1),
    ).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('rejects password hashing after module closure', async () => {
    const service =
      module.get(PasswordHashService);

    await module.close();

    closed = true;

    await expect(
      service.hashPassword(password),
    ).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('rejects queued work and waits for active work on close', async () => {
    const queue =
      module.get(PasswordOperationQueueService);

    const blocker = deferred<number>();

    const active = [
      queue.run(() => blocker.promise),
      queue.run(() => blocker.promise),
    ];

    const service =
      module.get(PasswordHashService);

    const waiting = service.hashPassword(password)
      .catch(error => error);

    let finished = false;

    const shutdown = module.close()
      .then(() => {
        finished = true;
        closed = true;
      });

    try {
      const error = await waiting;

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      await flush();

      expect(finished).toBe(false);
    } finally {
      blocker.resolve(1);

      await Promise.all(active);
      await shutdown;
    }

    expect(finished).toBe(true);
  });

  it('isolates independent application contexts', async () => {
    const second = await createModule();

    try {
      await second.init();

      expect(
        second.get(PasswordHashService),
      ).not.toBe(
        module.get(PasswordHashService),
      );

      expect(
        second.get(PasswordOperationQueueService),
      ).not.toBe(
        module.get(PasswordOperationQueueService),
      );
    } finally {
      await second.close();
    }
  });
});

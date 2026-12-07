import {
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
} from '@nestjs/common';

import {
  isSupportedPasswordHash,
} from './password-hash.policy.js';

import {
  PasswordOperationQueueService,
} from './password-operation-queue.service.js';

import {
  PasswordHashService,
} from './password-hash.service.js';

const password = ' SyntheticPassword123! ';

describe('PasswordHashService', () => {
  const queue = new PasswordOperationQueueService();

  const service = new PasswordHashService(queue);

  let storedHash: string;

  beforeAll(async () => {
    storedHash = await service.hashPassword(password);
  }, 15000);

  it('requires no rehash for an actual current Argon2id hash', () => {
    expect(service.needsRehash(storedHash)).toBe(false);
  });

  it('generates the supported Argon2id format', () => {
    expect(
      isSupportedPasswordHash(storedHash),
    ).toBe(true);

    expect(storedHash).toMatch(
      /^\$argon2id\$v=19\$m=65536,t=3,p=1\$/,
    );
  });

  it('uses a 16-byte salt and 32-byte digest', () => {
    const fields = storedHash.split('$');

    expect(
      Buffer.from(fields[4], 'base64').length,
    ).toBe(16);

    expect(
      Buffer.from(fields[5], 'base64').length,
    ).toBe(32);
  });

  it('does not include the plaintext password', () => {
    expect(storedHash).not.toContain(password);

    expect(storedHash).not.toContain(
      password.trim(),
    );
  });

  it('generates independent randomized salts', async () => {
    const second =
      await service.hashPassword(password);

    expect(second).not.toBe(storedHash);

    expect(second.split('$')[4]).not.toBe(
      storedHash.split('$')[4],
    );

    expect(
      await service.verifyPassword(
        password,
        second,
      ),
    ).toBe(true);
  });

  it('verifies the correct password', async () => {
    await expect(
      service.verifyPassword(
        password,
        storedHash,
      ),
    ).resolves.toBe(true);
  });

  it('rejects an incorrect password', async () => {
    await expect(
      service.verifyPassword(
        'IncorrectPassword123!',
        storedHash,
      ),
    ).resolves.toBe(false);
  });

  it('preserves surrounding whitespace', async () => {
    await expect(
      service.verifyPassword(
        password.trim(),
        storedHash,
      ),
    ).resolves.toBe(false);
  });

  it('preserves password case', async () => {
    await expect(
      service.verifyPassword(
        password.toLowerCase(),
        storedHash,
      ),
    ).resolves.toBe(false);
  });

  it('supports Unicode passwords', async () => {
    const unicode = 'मराठी🔐Password123!';

    const hash =
      await service.hashPassword(unicode);

    await expect(
      service.verifyPassword(unicode, hash),
    ).resolves.toBe(true);
  });

  it('does not normalize Unicode passwords', async () => {
    const composed = 'Caf\u00e9Password123!';

    const decomposed = composed.normalize('NFD');

    expect(composed).not.toBe(decomposed);

    const hash =
      await service.hashPassword(composed);

    await expect(
      service.verifyPassword(composed, hash),
    ).resolves.toBe(true);

    await expect(
      service.verifyPassword(decomposed, hash),
    ).resolves.toBe(false);
  });

  it('supports the minimum password length', async () => {
    const minimum = 'a'.repeat(8);

    const hash =
      await service.hashPassword(minimum);

    await expect(
      service.verifyPassword(minimum, hash),
    ).resolves.toBe(true);
  });

  it('supports the maximum password length', async () => {
    const maximum = '🔐'.repeat(128);

    const hash =
      await service.hashPassword(maximum);

    await expect(
      service.verifyPassword(maximum, hash),
    ).resolves.toBe(true);
  });

  it('does not truncate long valid passwords', async () => {
    const original = 'a'.repeat(127) + 'b';

    const different = 'a'.repeat(127) + 'c';

    const hash =
      await service.hashPassword(original);

    await expect(
      service.verifyPassword(original, hash),
    ).resolves.toBe(true);

    await expect(
      service.verifyPassword(different, hash),
    ).resolves.toBe(false);
  });

  const invalidPasswords: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    {},
    [],
    ['ValidPassword123!'],
    Buffer.from('ValidPassword123!'),
    '',
    'a'.repeat(7),
    'a'.repeat(129),
    ' '.repeat(8),
    'Password\0Example',
    'Password\nExample',
    'Password\rExample',
    'Password\tExample',
    'Password\uD800Example',
    'Password\uDC00Example',
  ];

  it.each(
    invalidPasswords.map(value => [value]),
  )('rejects invalid hashing input %#', async value => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    const error = await isolatedService
      .hashPassword(value)
      .catch(reason => reason);

    expect(error).toBeInstanceOf(
      BadRequestException,
    );

    expect(error.getStatus()).toBe(400);

    expect(error.message).toBe(
      'Invalid authentication request.',
    );

    expect(run).not.toHaveBeenCalled();
  });

  it.each(
    invalidPasswords.map(value => [value]),
  )('rejects invalid verification input %#', async value => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    await expect(
      isolatedService.verifyPassword(
        value,
        storedHash,
      ),
    ).resolves.toBe(false);

    expect(run).not.toHaveBeenCalled();
  });

  const invalidHashes: unknown[] = [
    undefined,
    null,
    false,
    123,
    {},
    [],
    '',
    'invalid-hash',
    'a'.repeat(129),
  ];

  it.each(
    invalidHashes.map(value => [value]),
  )('rejects unsupported stored hash %#', async value => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    await expect(
      isolatedService.verifyPassword(
        password,
        value,
      ),
    ).resolves.toBe(false);

    expect(run).not.toHaveBeenCalled();
  });

  it('rejects excessive memory parameters before queueing', async () => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    const excessive = storedHash.replace(
      'm=65536',
      'm=999999999',
    );

    await expect(
      isolatedService.verifyPassword(
        password,
        excessive,
      ),
    ).resolves.toBe(false);

    expect(run).not.toHaveBeenCalled();
  });

  it('rejects excessive iteration parameters before queueing', async () => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    const excessive = storedHash.replace(
      't=3',
      't=999999999',
    );

    await expect(
      isolatedService.verifyPassword(
        password,
        excessive,
      ),
    ).resolves.toBe(false);

    expect(run).not.toHaveBeenCalled();
  });

  it('rejects unsupported parallelism before queueing', async () => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    const excessive = storedHash.replace(
      'p=1',
      'p=999999999',
    );

    await expect(
      isolatedService.verifyPassword(
        password,
        excessive,
      ),
    ).resolves.toBe(false);

    expect(run).not.toHaveBeenCalled();
  });

  it('routes hashing and verification through the shared queue', async () => {
    const isolatedQueue =
      new PasswordOperationQueueService();

    const run = vi.spyOn(isolatedQueue, 'run');

    const isolatedService =
      new PasswordHashService(isolatedQueue);

    const hash =
      await isolatedService.hashPassword(password);

    await expect(
      isolatedService.verifyPassword(
        password,
        hash,
      ),
    ).resolves.toBe(true);

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('supports concurrent native operations through the queue', async () => {
    const hashes = await Promise.all(
      [1, 2, 3, 4].map(index =>
        service.hashPassword(
          `SyntheticConcurrent${index}!`,
        ),
      ),
    );

    expect(new Set(hashes).size).toBe(4);

    const results = await Promise.all(
      hashes.map((hash, index) =>
        service.verifyPassword(
          `SyntheticConcurrent${index + 1}!`,
          hash,
        ),
      ),
    );

    expect(results).toEqual([
      true,
      true,
      true,
      true,
    ]);
  }, 15000);
});

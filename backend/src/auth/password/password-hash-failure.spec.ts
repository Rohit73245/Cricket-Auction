import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import * as argon2 from 'argon2';

import {
  PasswordHashService,
} from './password-hash.service.js';

import {
  PasswordOperationQueueService,
} from './password-operation-queue.service.js';

vi.mock('argon2', () => ({
  argon2id: 2,
  hash: vi.fn(),
  verify: vi.fn(),
  needsRehash: vi.fn(),
}));

const password = ' SyntheticFailure123! ';

const encoded =
  '$argon2id$v=19$m=65536,t=3,p=1$' +
  Buffer.alloc(16, 7).toString('base64')
    .replace(/=+$/, '') +
  '$' +
  Buffer.alloc(32, 9).toString('base64')
    .replace(/=+$/, '');

const message =
  'Authentication temporarily unavailable. Please try again.';

function assertUnavailable(error: unknown): void {
  expect(error).toBeInstanceOf(
    ServiceUnavailableException,
  );

  const exception =
    error as ServiceUnavailableException;

  expect(exception.getStatus()).toBe(503);

  expect(exception.message).toBe(message);

  expect(JSON.stringify(exception.getResponse()))
    .not.toContain(password);

  expect(JSON.stringify(exception.getResponse()))
    .not.toContain(encoded);

  expect(JSON.stringify(exception.getResponse()))
    .not.toContain('SyntheticNativeFailure');
}

describe('Password rehash and native failure protection', () => {
  let queue: PasswordOperationQueueService;
  let service: PasswordHashService;

  beforeEach(() => {
    vi.resetAllMocks();

    queue = new PasswordOperationQueueService();

    service = new PasswordHashService(queue);

    vi.mocked(argon2.hash).mockResolvedValue(
      encoded as never,
    );

    vi.mocked(argon2.verify).mockResolvedValue(true);

    vi.mocked(argon2.needsRehash)
      .mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports that a current hash needs no rehash', () => {
    expect(service.needsRehash(encoded)).toBe(false);

    expect(argon2.needsRehash).toHaveBeenCalledWith(
      encoded,
      {
        version: 19,
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 1,
      },
    );
  });

  it('preserves a native rehash recommendation', () => {
    vi.mocked(argon2.needsRehash)
      .mockReturnValue(true);

    expect(service.needsRehash(encoded)).toBe(true);
  });

  const unsupported: unknown[] = [
    undefined,
    null,
    123,
    {},
    [],
    '',
    'invalid-hash',
    encoded.replace('argon2id', 'argon2i'),
    encoded.replace('v=19', 'v=16'),
    encoded.replace('m=65536', 'm=19456'),
    encoded.replace('m=65536', 'm=999999999'),
    encoded.replace('t=3', 't=2'),
    encoded.replace('t=3', 't=999999999'),
    encoded.replace('p=1', 'p=4'),
  ];

  it.each(
    unsupported.map(value => [value]),
  )('rejects unsupported rehash input %#', value => {
    let error: unknown;

    try {
      service.needsRehash(value);
    } catch (reason) {
      error = reason;
    }

    assertUnavailable(error);

    expect(argon2.needsRehash)
      .not.toHaveBeenCalled();
  });

  it('sanitizes native rehash inspection errors', () => {
    vi.mocked(argon2.needsRehash)
      .mockImplementation(() => {
        throw new Error(
          `SyntheticNativeFailure ${password} ${encoded}`,
        );
      });

    let error: unknown;

    try {
      service.needsRehash(encoded);
    } catch (reason) {
      error = reason;
    }

    assertUnavailable(error);
  });

  it('sanitizes native hashing rejection', async () => {
    vi.mocked(argon2.hash).mockRejectedValueOnce(
      new Error(
        `SyntheticNativeFailure ${password} ${encoded}`,
      ),
    );

    const error = await service.hashPassword(password)
      .catch(reason => reason);

    assertUnavailable(error);
  });

  it('sanitizes synchronous native hashing errors', async () => {
    vi.mocked(argon2.hash)
      .mockImplementationOnce(() => {
        throw new Error('SyntheticNativeFailure');
      });

    const error = await service.hashPassword(password)
      .catch(reason => reason);

    assertUnavailable(error);
  });

  it('rejects an unsupported native hashing result', async () => {
    vi.mocked(argon2.hash)
      .mockResolvedValueOnce('invalid-hash' as never);

    const error = await service.hashPassword(password)
      .catch(reason => reason);

    assertUnavailable(error);
  });

  it('sanitizes native verification rejection', async () => {
    vi.mocked(argon2.verify).mockRejectedValueOnce(
      new Error(
        `SyntheticNativeFailure ${password} ${encoded}`,
      ),
    );

    const error = await service
      .verifyPassword(password, encoded)
      .catch(reason => reason);

    assertUnavailable(error);
  });

  it('sanitizes synchronous verification errors', async () => {
    vi.mocked(argon2.verify)
      .mockImplementationOnce(() => {
        throw new Error('SyntheticNativeFailure');
      });

    const error = await service
      .verifyPassword(password, encoded)
      .catch(reason => reason);

    assertUnavailable(error);
  });

  it('preserves ordinary incorrect-password results', async () => {
    vi.mocked(argon2.verify)
      .mockResolvedValueOnce(false);

    await expect(
      service.verifyPassword(password, encoded),
    ).resolves.toBe(false);
  });

  it('recovers queue capacity after hashing failure', async () => {
    vi.mocked(argon2.hash)
      .mockRejectedValueOnce(new Error('Failure'))
      .mockRejectedValueOnce(new Error('Failure'));

    const failures = await Promise.allSettled([
      service.hashPassword(password),
      service.hashPassword(password),
    ]);

    for (const result of failures) {
      expect(result.status).toBe('rejected');
    }

    await expect(
      service.hashPassword(password),
    ).resolves.toBe(encoded);

    await expect(
      service.verifyPassword(password, encoded),
    ).resolves.toBe(true);
  });

  it('does not perform native verification for unsafe hashes', async () => {
    await expect(
      service.verifyPassword(
        password,
        encoded.replace('m=65536', 'm=999999999'),
      ),
    ).resolves.toBe(false);

    expect(argon2.verify).not.toHaveBeenCalled();
  });

  it('does not consume queue capacity for rehash inspection', () => {
    const run = vi.spyOn(queue, 'run');

    expect(service.needsRehash(encoded)).toBe(false);

    expect(run).not.toHaveBeenCalled();
  });
});

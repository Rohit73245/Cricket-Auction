import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  randomBytes,
} from 'node:crypto';

import {
  PASSWORD_HASH_POLICY,
  isSupportedPasswordHash,
} from './password-hash.policy.js';

const prefix =
  '$argon2id$v=19$m=65536,t=3,p=1$';

function encode(value: Buffer): string {
  return value.toString('base64')
    .replace(/=+$/, '');
}

const salt = encode(Buffer.alloc(16, 7));

const digest = encode(Buffer.alloc(32, 9));

const validHash = `${prefix}${salt}$${digest}`;

describe('Password hashing policy', () => {
  it('uses the finalized development parameters', () => {
    expect(PASSWORD_HASH_POLICY).toEqual({
      algorithm: 'argon2id',
      version: 19,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
      saltLength: 16,
      hashLength: 32,
      maxEncodedLength: 128,
      maxConcurrentOperations: 2,
      maxQueuedOperations: 20,
      maxQueueWaitMs: 3000,
    });
  });

  it('keeps the policy immutable', () => {
    expect(
      Object.isFrozen(PASSWORD_HASH_POLICY),
    ).toBe(true);
  });

  it('accepts the supported encoded format', () => {
    expect(
      isSupportedPasswordHash(validHash),
    ).toBe(true);
  });

  it('accepts canonical randomized encodings', () => {
    for (let i = 0; i < 100; i++) {
      const candidate =
        `${prefix}${encode(randomBytes(16))}` +
        `$${encode(randomBytes(32))}`;

      expect(
        isSupportedPasswordHash(candidate),
      ).toBe(true);
    }
  });

  const invalidInputs: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    {},
    [],
    [validHash],
    Buffer.from(validHash),
    new String(validHash),
    '',
    'invalid-hash',
    'a'.repeat(129),
  ];

  it.each(
    invalidInputs.map(value => [value]),
  )('rejects unsupported input %#', value => {
    expect(
      isSupportedPasswordHash(value),
    ).toBe(false);
  });

  const invalidFormats = [
    validHash.replace('argon2id', 'argon2i'),
    validHash.replace('argon2id', 'argon2d'),
    validHash.replace('argon2id', 'ARGON2ID'),
    validHash.replace('v=19', 'v=16'),
    validHash.replace('v=19', 'v=019'),
    validHash.replace('v=19$', ''),
    validHash.replace('m=65536', 'm=65535'),
    validHash.replace('m=65536', 'm=65537'),
    validHash.replace('m=65536', 'm=999999999'),
    validHash.replace('m=65536', 'm=065536'),
    validHash.replace('m=65536', 'm=-65536'),
    validHash.replace('m=65536', 'm=0'),
    validHash.replace('t=3', 't=2'),
    validHash.replace('t=3', 't=4'),
    validHash.replace('t=3', 't=999999999'),
    validHash.replace('t=3', 't=03'),
    validHash.replace('p=1', 'p=2'),
    validHash.replace('p=1', 'p=0'),
    validHash.replace('p=1', 'p=999999999'),
    validHash.replace('p=1', 'p=01'),
    validHash.replace(
      'm=65536,t=3,p=1',
      't=3,m=65536,p=1',
    ),
    validHash.replace(
      'm=65536,t=3,p=1',
      'm=65536,t=3,p=1,m=65536',
    ),
    validHash.replace(
      'p=1$',
      'p=1,keyid=YWJj$',
    ),
    validHash.replace(
      'p=1$',
      'p=1,data=YWJj$',
    ),
    ` ${validHash}`,
    `${validHash} `,
    `${validHash}\n`,
    `${validHash}\r`,
    `${validHash}\0`,
    `${validHash}\u2028`,
    `${validHash}$`,
    `${validHash}$extra`,
    validHash.slice(1),
    `${prefix}${salt}`,
    `${prefix}$${digest}`,
    `${prefix}${salt}$`,
  ];

  it.each(invalidFormats)(
    'rejects invalid encoded format %#',
    value => {
      expect(
        isSupportedPasswordHash(value),
      ).toBe(false);
    },
  );

  const invalidSalts = [
    encode(Buffer.alloc(15)),
    encode(Buffer.alloc(17)),
    `${salt}==`,
    salt.slice(0, -1),
    `${salt}A`,
    `-${salt.slice(1)}`,
    `_${salt.slice(1)}`,
    `!${salt.slice(1)}`,
    ` ${salt.slice(1)}`,
    `\n${salt.slice(1)}`,
    `é${salt.slice(1)}`,
    `${salt.slice(0, -1)}B`,
  ];

  it.each(invalidSalts)(
    'rejects invalid salt %#',
    value => {
      expect(
        isSupportedPasswordHash(
          `${prefix}${value}$${digest}`,
        ),
      ).toBe(false);
    },
  );

  const invalidDigests = [
    encode(Buffer.alloc(31)),
    encode(Buffer.alloc(33)),
    `${digest}=`,
    digest.slice(0, -1),
    `${digest}A`,
    `-${digest.slice(1)}`,
    `_${digest.slice(1)}`,
    `!${digest.slice(1)}`,
    ` ${digest.slice(1)}`,
    `\n${digest.slice(1)}`,
    `é${digest.slice(1)}`,
    `${digest.slice(0, -1)}B`,
  ];

  it.each(invalidDigests)(
    'rejects invalid digest %#',
    value => {
      expect(
        isSupportedPasswordHash(
          `${prefix}${salt}$${value}`,
        ),
      ).toBe(false);
    },
  );
});

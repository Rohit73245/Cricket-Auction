import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

vi.mock('../password/password-hash.policy.js', () => ({
  isSupportedPasswordHash: vi.fn(),
}));

const PASSWORD = ' SyntheticPolicyPassword45 ';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

describe('Dummy password verification defensive policy', () => {
  const supported = vi.mocked(isSupportedPasswordHash);

  const verifyPassword =
    vi.fn<PasswordHashService['verifyPassword']>();

  const hashPassword =
    vi.fn<PasswordHashService['hashPassword']>();

  const needsRehash =
    vi.fn<PasswordHashService['needsRehash']>();

  let service: DummyPasswordVerificationService;

  beforeEach(() => {
    supported.mockReset();
    supported.mockReturnValue(false);

    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(false);

    hashPassword.mockReset();
    needsRehash.mockReset();

    service = new DummyPasswordVerificationService({
      verifyPassword,
      hashPassword,
      needsRehash,
    } as unknown as PasswordHashService);
  });

  it('fails closed when the dummy hash is unsupported', async () => {
    const error = await service.verify(PASSWORD).then(
      () => {
        throw new Error('Expected unsupported hash rejection');
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    const unavailable = error as ServiceUnavailableException;

    expect(unavailable.getStatus()).toBe(503);
    expect(unavailable.message).toBe(UNAVAILABLE);

    expect(supported).toHaveBeenCalledTimes(1);

    expect(verifyPassword).not.toHaveBeenCalled();
    expect(hashPassword).not.toHaveBeenCalled();
    expect(needsRehash).not.toHaveBeenCalled();
  });

  it('never falls back to verification or hashing for an unsupported hash', async () => {
    await expect(service.verify(PASSWORD))
      .rejects.toThrow(UNAVAILABLE);

    await expect(service.verify('OtherSyntheticPassword45'))
      .rejects.toThrow(UNAVAILABLE);

    expect(supported).toHaveBeenCalledTimes(2);

    expect(verifyPassword).not.toHaveBeenCalled();
    expect(hashPassword).not.toHaveBeenCalled();
    expect(needsRehash).not.toHaveBeenCalled();
  });

  it('does not expose the password or dummy hash in the policy error', async () => {
    const error = await service.verify(PASSWORD).then(
      () => {
        throw new Error('Expected policy failure');
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    const unavailable = error as ServiceUnavailableException;

    const response = JSON.stringify(
      unavailable.getResponse(),
    );

    expect(response).not.toContain(PASSWORD);

    const encoded = supported.mock.calls[0][0];

    expect(typeof encoded).toBe('string');
    expect(response).not.toContain(String(encoded));

    expect(verifyPassword).not.toHaveBeenCalled();
  });
});

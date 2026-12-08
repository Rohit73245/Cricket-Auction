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

const PASSWORD = ' SyntheticDummyPassword45 ';

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

describe('DummyPasswordVerificationService', () => {
  const verifyPassword =
    vi.fn<PasswordHashService['verifyPassword']>();

  const hashPassword =
    vi.fn<PasswordHashService['hashPassword']>();

  const needsRehash =
    vi.fn<PasswordHashService['needsRehash']>();

  let service: DummyPasswordVerificationService;

  beforeEach(() => {
    verifyPassword.mockReset();
    hashPassword.mockReset();
    needsRehash.mockReset();

    verifyPassword.mockResolvedValue(false);

    service = new DummyPasswordVerificationService({
      verifyPassword,
      hashPassword,
      needsRehash,
    } as unknown as PasswordHashService);
  });

  describe('Verification delegation', () => {
    it('delegates exactly one verification operation', async () => {
      await service.verify(PASSWORD);

      expect(verifyPassword).toHaveBeenCalledTimes(1);
      expect(verifyPassword.mock.calls[0]).toHaveLength(2);
    });

    it('forwards the exact supplied password', async () => {
      await service.verify(PASSWORD);

      expect(verifyPassword.mock.calls[0][0])
        .toBe(PASSWORD);
    });

    it('preserves password whitespace', async () => {
      const password = '  SyntheticPassword45  ';

      await service.verify(password);

      expect(verifyPassword.mock.calls[0][0])
        .toBe(password);
    });

    it('preserves Unicode password content', async () => {
      const password = ' सुरक्षित🔐Password45 ';

      await service.verify(password);

      expect(verifyPassword.mock.calls[0][0])
        .toBe(password);
    });

    it('supplies a policy-compatible Argon2id hash', async () => {
      await service.verify(PASSWORD);

      const encoded = verifyPassword.mock.calls[0][1];

      expect(typeof encoded).toBe('string');
      expect(isSupportedPasswordHash(encoded)).toBe(true);
    });

    it('reuses the same dummy hash across requests', async () => {
      await service.verify(PASSWORD);
      await service.verify('DifferentSyntheticPassword45');

      expect(verifyPassword).toHaveBeenCalledTimes(2);

      expect(verifyPassword.mock.calls[0][1])
        .toBe(verifyPassword.mock.calls[1][1]);
    });

    it('does not generate a new password hash', async () => {
      await service.verify(PASSWORD);

      expect(hashPassword).not.toHaveBeenCalled();
    });

    it('does not request password rehashing', async () => {
      await service.verify(PASSWORD);

      expect(needsRehash).not.toHaveBeenCalled();
    });
  });

  describe('Non-authorizing completion', () => {
    it('discards an unsuccessful verification result', async () => {
      verifyPassword.mockResolvedValueOnce(false);

      await expect(service.verify(PASSWORD))
        .resolves.toBeUndefined();

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('discards a successful verification result', async () => {
      verifyPassword.mockResolvedValueOnce(true);

      await expect(service.verify(PASSWORD))
        .resolves.toBeUndefined();

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('returns identical completion for either result', async () => {
      verifyPassword
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      const positive = await service.verify(PASSWORD);
      const negative = await service.verify(PASSWORD);

      expect(positive).toBeUndefined();
      expect(negative).toBeUndefined();
      expect(positive).toBe(negative);
    });
  });

  describe('Infrastructure failure sanitization', () => {
    it('maps unexpected verification errors to HTTP 503', async () => {
      verifyPassword.mockRejectedValueOnce(
        new Error('Synthetic internal verification failure'),
      );

      await expect(service.verify(PASSWORD))
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('does not expose underlying error details', async () => {
      const internal = new Error(
        'Synthetic private diagnostic information',
      );

      verifyPassword.mockRejectedValueOnce(internal);

      const error = await service.verify(PASSWORD).then(
        () => {
          throw new Error('Expected verification rejection');
        },
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      const unavailable = error as ServiceUnavailableException;

      expect(unavailable).not.toBe(internal);
      expect(unavailable.getStatus()).toBe(503);
      expect(unavailable.message).toBe(UNAVAILABLE);

      expect(JSON.stringify(unavailable.getResponse()))
        .not.toContain(internal.message);

      expect(JSON.stringify(unavailable.getResponse()))
        .not.toContain(PASSWORD);
    });

    it('sanitizes an existing service-unavailable error', async () => {
      const internal = new ServiceUnavailableException(
        'Synthetic queue diagnostic',
      );

      verifyPassword.mockRejectedValueOnce(internal);

      const error = await service.verify(PASSWORD).then(
        () => {
          throw new Error('Expected verification rejection');
        },
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(error).not.toBe(internal);

      const unavailable = error as ServiceUnavailableException;

      expect(unavailable.getStatus()).toBe(503);
      expect(unavailable.message).toBe(UNAVAILABLE);
    });

    it('sanitizes non-Error rejection values', async () => {
      verifyPassword.mockRejectedValueOnce(
        'Synthetic private rejection',
      );

      await expect(service.verify(PASSWORD))
        .rejects.toThrow(UNAVAILABLE);

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('sanitizes synchronous dependency failures', async () => {
      verifyPassword.mockImplementationOnce(() => {
        throw new Error('Synthetic synchronous failure');
      });

      await expect(service.verify(PASSWORD))
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('does not retry or fall back to new hashing on failure', async () => {
      verifyPassword.mockRejectedValueOnce(
        new Error('Synthetic failure'),
      );

      await expect(service.verify(PASSWORD))
        .rejects.toThrow(UNAVAILABLE);

      expect(verifyPassword).toHaveBeenCalledTimes(1);
      expect(hashPassword).not.toHaveBeenCalled();
      expect(needsRehash).not.toHaveBeenCalled();
    });
  });

  describe('Asynchronous completion and recovery', () => {
    it('waits for the delegated verification to finish', async () => {
      let finish!: (value: boolean) => void;

      verifyPassword.mockImplementationOnce(
        () => new Promise<boolean>(resolve => {
          finish = resolve;
        }),
      );

      let completed = false;

      const pending = service.verify(PASSWORD).then(result => {
        completed = true;
        return result;
      });

      await Promise.resolve();

      expect(completed).toBe(false);
      expect(verifyPassword).toHaveBeenCalledTimes(1);

      finish(false);

      await expect(pending).resolves.toBeUndefined();
      expect(completed).toBe(true);
    });

    it('propagates a delayed failure as a sanitized error', async () => {
      let fail!: (reason: unknown) => void;

      verifyPassword.mockImplementationOnce(
        () => new Promise<boolean>((_resolve, reject) => {
          fail = reject;
        }),
      );

      const pending = service.verify(PASSWORD);

      const assertion = expect(pending)
        .rejects.toThrow(UNAVAILABLE);

      fail(new Error('Synthetic delayed failure'));

      await assertion;

      expect(verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('allows later verification after an earlier failure', async () => {
      verifyPassword.mockRejectedValueOnce(
        new Error('Synthetic temporary failure'),
      );

      await expect(service.verify(PASSWORD))
        .rejects.toThrow(UNAVAILABLE);

      await expect(service.verify(PASSWORD))
        .resolves.toBeUndefined();

      expect(verifyPassword).toHaveBeenCalledTimes(2);
    });

    it('keeps concurrent delegated results independent', async () => {
      verifyPassword
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      const results = await Promise.all([
        service.verify(PASSWORD),
        service.verify('OtherSyntheticPassword45'),
      ]);

      expect(results).toEqual([undefined, undefined]);
      expect(verifyPassword).toHaveBeenCalledTimes(2);

      expect(verifyPassword.mock.calls[0][0])
        .toBe(PASSWORD);

      expect(verifyPassword.mock.calls[1][0])
        .toBe('OtherSyntheticPassword45');
    });
  });
});

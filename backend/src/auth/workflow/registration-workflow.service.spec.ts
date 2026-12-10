import {
  BadRequestException,
  Logger,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AccountCreationService,
} from '../account/account-creation.service.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

import {
  RegistrationWorkflowService,
} from './registration-workflow.service.js';

import type {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

const PASSWORD = ' SyntheticWorkflowPassword45 ';

const INPUT: RegisterDto = {
  fullName: '  Synthetic Account  ',
  username: 'SyntheticUser',
  email: ' USER@Example.com ',
  password: PASSWORD,
  confirmPassword: PASSWORD,
};

const ACCOUNT: OwnAccountResponse = Object.freeze({
  id: 'abcdef12-1234-4234-8234-123456789012',
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  email: 'user@example.com',
  emailVerified: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
});

describe('RegistrationWorkflowService', () => {
  const createPasswordAccount =
    vi.fn<AccountCreationService['createPasswordAccount']>();

  const deliver =
    vi.fn<EmailVerificationDeliveryService['deliver']>();

  let service: RegistrationWorkflowService;

  beforeEach(() => {
    createPasswordAccount.mockReset();
    createPasswordAccount.mockResolvedValue(ACCOUNT);

    deliver.mockReset();
    deliver.mockResolvedValue({ kind: 'SENT' });

    vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    service = new RegistrationWorkflowService(
      { createPasswordAccount } as unknown as AccountCreationService,
      { deliver } as unknown as EmailVerificationDeliveryService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Successful registration and delegation', () => {
    it('returns the account creation result', async () => {
      await expect(service.register(INPUT))
        .resolves.toBe(ACCOUNT);
    });

    it('delegates account creation exactly once', async () => {
      await service.register(INPUT);

      expect(createPasswordAccount)
        .toHaveBeenCalledExactlyOnceWith(INPUT);
    });

    it('forwards the original registration object', async () => {
      const input = { ...INPUT };

      await service.register(input);

      expect(createPasswordAccount.mock.calls[0][0])
        .toBe(input);
    });
  });

  describe('Password and input preservation', () => {
    it('preserves password whitespace and confirmation', async () => {
      await service.register(INPUT);

      const forwarded =
        createPasswordAccount.mock.calls[0][0];

      expect(forwarded.password).toBe(PASSWORD);
      expect(forwarded.confirmPassword).toBe(PASSWORD);
    });

    it('preserves exact Unicode password content', async () => {
      const password = ' सुरक्षित🔐Password ';

      await service.register({
        ...INPUT,
        password,
        confirmPassword: password,
      });

      const forwarded =
        createPasswordAccount.mock.calls[0][0];

      expect(forwarded.password).toBe(password);
      expect(forwarded.confirmPassword).toBe(password);
    });

    it('does not mutate registration input', async () => {
      const input = Object.freeze({ ...INPUT });

      await service.register(input);

      expect(input).toEqual(INPUT);
    });
  });

  describe('Safe account response', () => {
    it('preserves the unverified email status', async () => {
      const result = await service.register(INPUT);

      expect(result.emailVerified).toBe(false);
    });

    it('preserves exactly the seven safe response fields', async () => {
      const result = await service.register(INPUT);

      expect(Object.keys(result).sort()).toEqual([
        'createdAt',
        'email',
        'emailVerified',
        'fullName',
        'id',
        'updatedAt',
        'username',
      ]);

      expect(result).toEqual(ACCOUNT);
    });

    it('does not append credentials or session information', async () => {
      const result = await service.register(INPUT);

      for (const field of [
        'password',
        'confirmPassword',
        'passwordHash',
        'usernameNormalized',
        'accessToken',
        'refreshToken',
        'sessionId',
        'tokenType',
        'expiresIn',
        'role',
      ]) {
        expect(result).not.toHaveProperty(field);
      }

      expect(JSON.stringify(result))
        .not.toContain(PASSWORD);
    });

    it('preserves the frozen account response', async () => {
      const result = await service.register(INPUT);

      expect(Object.isFrozen(result)).toBe(true);
      expect(result).toBe(ACCOUNT);
    });
  });

  describe('Failure propagation without retries', () => {
    it.each([
      {
        name: 'invalid registration',
        error: new BadRequestException(
          'Invalid authentication request.',
        ),
        status: 400,
        input: {
          ...INPUT,
          confirmPassword: 'DifferentPassword',
        },
      },
      {
        name: 'duplicate account',
        error: new ConflictException(
          'Unable to create account with the supplied details.',
        ),
        status: 409,
        input: INPUT,
      },
      {
        name: 'infrastructure failure',
        error: new ServiceUnavailableException(
          'Authentication temporarily unavailable. Please try again.',
        ),
        status: 503,
        input: INPUT,
      },
    ])('preserves $name without retrying', async ({
      error,
      status,
      input,
    }) => {
      createPasswordAccount.mockRejectedValueOnce(error);

      await expect(service.register(input))
        .rejects.toBe(error);

      expect(error.getStatus()).toBe(status);

      expect(createPasswordAccount)
        .toHaveBeenCalledExactlyOnceWith(input);
    });
  });

  describe('Asynchronous completion and recovery', () => {
    it('waits for account creation before returning success', async () => {
      let finish!: (value: OwnAccountResponse) => void;

      createPasswordAccount.mockImplementationOnce(
        () => new Promise<OwnAccountResponse>(resolve => {
          finish = resolve;
        }),
      );

      let completed = false;

      const pending = service.register(INPUT).then(result => {
        completed = true;
        return result;
      });

      await Promise.resolve();

      expect(completed).toBe(false);
      expect(createPasswordAccount).toHaveBeenCalledTimes(1);

      finish(ACCOUNT);

      await expect(pending).resolves.toBe(ACCOUNT);
      expect(completed).toBe(true);
    });

    it('allows a later registration after an earlier failure', async () => {
      const error = new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );

      createPasswordAccount.mockRejectedValueOnce(error);

      await expect(service.register(INPUT))
        .rejects.toBe(error);

      await expect(service.register(INPUT))
        .resolves.toBe(ACCOUNT);

      expect(createPasswordAccount).toHaveBeenCalledTimes(2);
    });
  });

  describe('Verification email delivery', () => {
    it('delivers using the persisted account identity', async () => {
      await service.register(INPUT);

      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        ACCOUNT.id,
      );
    });

    it('waits for account creation before initiating delivery', async () => {
      let finish!: (account: OwnAccountResponse) => void;

      createPasswordAccount.mockReturnValueOnce(
        new Promise<OwnAccountResponse>((resolve) => {
          finish = resolve;
        }),
      );

      const pending = service.register(INPUT);

      expect(deliver).not.toHaveBeenCalled();

      finish(ACCOUNT);

      await expect(pending).resolves.toBe(ACCOUNT);

      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('does not deliver when account creation fails', async () => {
      const error = new ConflictException('Synthetic conflict');

      createPasswordAccount.mockRejectedValueOnce(error);

      await expect(service.register(INPUT)).rejects.toBe(error);

      expect(deliver).not.toHaveBeenCalled();
    });

    it.each([
      'NOT_ELIGIBLE',
      'COOLDOWN',
      'DELIVERY_FAILED',
    ] as const)(
      'preserves registration success for %s',
      async (kind) => {
        deliver.mockResolvedValueOnce({ kind });

        await expect(service.register(INPUT))
          .resolves.toBe(ACCOUNT);

        expect(deliver).toHaveBeenCalledTimes(1);
        expect(createPasswordAccount).toHaveBeenCalledTimes(1);

        expect(Logger.prototype.warn)
          .toHaveBeenCalledExactlyOnceWith(
            'Registration verification email was not confirmed.',
          );
      },
    );

    it.each([
      new Error('Synthetic SMTP secret'),
      new ServiceUnavailableException('Synthetic token secret'),
      'Synthetic sensitive failure',
      null,
      undefined,
    ])(
      'preserves successful registration after delivery rejection',
      async (error) => {
        deliver.mockRejectedValueOnce(error);

        await expect(service.register(INPUT))
          .resolves.toBe(ACCOUNT);

        expect(deliver).toHaveBeenCalledTimes(1);
        expect(createPasswordAccount).toHaveBeenCalledTimes(1);

        expect(Logger.prototype.warn)
          .toHaveBeenCalledExactlyOnceWith(
            'Registration verification email was not confirmed.',
          );
      },
    );

    it('handles synchronous delivery exceptions', async () => {
      deliver.mockImplementationOnce(() => {
        throw new Error('Synthetic secret');
      });

      await expect(service.register(INPUT))
        .resolves.toBe(ACCOUNT);
    });

    it('preserves successful registration if logging fails', async () => {
      deliver.mockResolvedValueOnce({
        kind: 'DELIVERY_FAILED',
      });

      vi.mocked(Logger.prototype.warn)
        .mockImplementationOnce(() => {
          throw new Error('Synthetic logging failure');
        });

      await expect(service.register(INPUT))
        .resolves.toBe(ACCOUNT);
    });

    it('does not log a delivery warning on success', async () => {
      await service.register(INPUT);

      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it('does not expose delivery metadata', async () => {
      const result = await service.register(INPUT);

      expect(result).toBe(ACCOUNT);
      expect(result).not.toHaveProperty('kind');
      expect(result).not.toHaveProperty('token');
      expect(result).not.toHaveProperty('deliveryStatus');
      expect(result).not.toHaveProperty('sessionId');
    });

    it('waits for the delivery attempt to settle', async () => {
      let finish!: () => void;

      deliver.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ kind: 'SENT' });
        }),
      );

      let completed = false;

      const pending = service.register(INPUT).then(result => {
        completed = true;
        return result;
      });

      await Promise.resolve();

      expect(deliver).toHaveBeenCalledTimes(1);
      expect(completed).toBe(false);

      finish();

      await expect(pending).resolves.toBe(ACCOUNT);
    });
  });

});

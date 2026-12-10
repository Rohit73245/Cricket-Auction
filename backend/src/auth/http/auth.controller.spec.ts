import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Response } from 'express';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthController } from './auth.controller.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

import type {
  LoginDto,
} from '../dto/login.dto.js';

import type {
  RegistrationWorkflowService,
} from '../workflow/registration-workflow.service.js';

import type {
  LoginWorkflowService,
  InternalLoginResult,
} from '../workflow/login-workflow.service.js';

import type {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import type {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

const REGISTER_BODY = {
  fullName: 'Synthetic Test User',
  username: 'synthetic_user',
  email: 'synthetic@example.test',
  password: 'SyntheticPassword123!',
} as RegisterDto;

const LOGIN_BODY = {
  identifier: 'synthetic_user',
  password: 'SyntheticPassword123!',
} as LoginDto;

const ACCOUNT = Object.freeze({
  id: USER_ID,
  fullName: 'Synthetic Test User',
  username: 'synthetic_user',
  email: 'synthetic@example.test',
  emailVerified: false,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
});

const INTERNAL_LOGIN: InternalLoginResult = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer',
  expiresIn: 900,
  refreshToken: 'synthetic-refresh-token',
  sessionCreatedAt: '2026-12-10T00:00:00.000Z',
  sessionExpiresAt: '2027-01-09T00:00:00.000Z',
});

const PUBLIC_LOGIN = Object.freeze({
  userId: USER_ID,
  accessToken: INTERNAL_LOGIN.accessToken,
  tokenType: 'Bearer',
  expiresIn: 900,
});

describe('AuthController', () => {
  const registration = {
    register: vi.fn(),
  };

  const loginWorkflow = {
    login: vi.fn(),
  };

  const cookies = {
    set: vi.fn(),
  };

  const revocations = {
    revokeSession: vi.fn(),
  };

  const response = {
    getHeader: vi.fn(() => undefined),
    removeHeader: vi.fn(),
    setHeader: vi.fn(),
    cookie: vi.fn(),
  } as unknown as Response;

  let controller: AuthController;

  beforeEach(() => {
    vi.resetAllMocks();

    registration.register.mockResolvedValue(ACCOUNT);
    loginWorkflow.login.mockResolvedValue(INTERNAL_LOGIN);
    revocations.revokeSession.mockResolvedValue(undefined);

    controller = new AuthController(
      registration as unknown as RegistrationWorkflowService,
      loginWorkflow as unknown as LoginWorkflowService,
      cookies as unknown as RefreshCookieService,
      revocations as unknown as SessionRevocationService,
    );
  });

  describe('registration', () => {
    it('delegates the exact validated registration DTO', async () => {
      await controller.register(REGISTER_BODY);

      expect(registration.register).toHaveBeenCalledTimes(1);
      expect(registration.register.mock.calls[0][0])
        .toBe(REGISTER_BODY);
    });

    it('returns exactly the approved account fields', async () => {
      expect(await controller.register(REGISTER_BODY))
        .toStrictEqual(ACCOUNT);
    });

    it('preserves the email-unverified state', async () => {
      const result = await controller.register(REGISTER_BODY);

      expect(result.emailVerified).toBe(false);
    });

    it('returns a frozen response', async () => {
      const result = await controller.register(REGISTER_BODY);

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('excludes unexpected sensitive account fields', async () => {
      registration.register.mockResolvedValue({
        ...ACCOUNT,
        passwordHash: 'synthetic-private-hash',
        refreshToken: 'synthetic-private-token',
        sessionId: SESSION_ID,
        role: 'HOST',
      });

      const result = await controller.register(REGISTER_BODY);

      expect(result).toStrictEqual(ACCOUNT);
      expect(JSON.stringify(result)).not.toContain(
        'synthetic-private',
      );
    });

    it('does not create login credentials or issue cookies', async () => {
      await controller.register(REGISTER_BODY);

      expect(loginWorkflow.login).not.toHaveBeenCalled();
      expect(cookies.set).not.toHaveBeenCalled();
      expect(revocations.revokeSession).not.toHaveBeenCalled();
    });
  });

  describe('login success', () => {
    it('delegates the exact validated login DTO', async () => {
      await controller.login(LOGIN_BODY, response);

      expect(loginWorkflow.login).toHaveBeenCalledTimes(1);
      expect(loginWorkflow.login.mock.calls[0][0])
        .toBe(LOGIN_BODY);
    });

    it('returns exactly the four approved public fields', async () => {
      expect(await controller.login(LOGIN_BODY, response))
        .toStrictEqual(PUBLIC_LOGIN);
    });

    it('returns a frozen public response', async () => {
      const result = await controller.login(LOGIN_BODY, response);

      expect(Object.isFrozen(result)).toBe(true);
    });

    it('delivers the refresh token only through the cookie service', async () => {
      const result = await controller.login(LOGIN_BODY, response);

      expect(cookies.set).toHaveBeenCalledTimes(1);
      expect(cookies.set).toHaveBeenCalledWith(
        response,
        INTERNAL_LOGIN.refreshToken,
        new Date(INTERNAL_LOGIN.sessionExpiresAt),
      );

      expect(JSON.stringify(result)).not.toContain(
        INTERNAL_LOGIN.refreshToken,
      );
    });

    it('does not expose internal session metadata', async () => {
      const result = await controller.login(LOGIN_BODY, response);

      expect(result).not.toHaveProperty('sessionId');
      expect(result).not.toHaveProperty('sessionCreatedAt');
      expect(result).not.toHaveProperty('sessionExpiresAt');
    });

    it('does not extend the original session expiry', async () => {
      await controller.login(LOGIN_BODY, response);

      const expiry = cookies.set.mock.calls[0][2];

      expect(expiry).toBeInstanceOf(Date);
      expect(expiry.toISOString())
        .toBe(INTERNAL_LOGIN.sessionExpiresAt);
    });

    it('excludes unexpected fields from the internal result', async () => {
      loginWorkflow.login.mockResolvedValue({
        ...INTERNAL_LOGIN,
        passwordHash: 'synthetic-private-hash',
        reservationId: 'synthetic-reservation',
        role: 'HOST',
      });

      expect(await controller.login(LOGIN_BODY, response))
        .toStrictEqual(PUBLIC_LOGIN);
    });

    it('does not revoke a successfully delivered session', async () => {
      await controller.login(LOGIN_BODY, response);

      expect(revocations.revokeSession).not.toHaveBeenCalled();
      expect(registration.register).not.toHaveBeenCalled();
    });
  });

  describe('workflow failures', () => {
    it('preserves registration validation failures', async () => {
      const error = new BadRequestException('Invalid request.');

      registration.register.mockRejectedValue(error);

      await expect(controller.register(REGISTER_BODY))
        .rejects.toBe(error);

      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('preserves registration conflict failures', async () => {
      const error = new ConflictException('Account conflict.');

      registration.register.mockRejectedValue(error);

      await expect(controller.register(REGISTER_BODY))
        .rejects.toBe(error);

      expect(loginWorkflow.login).not.toHaveBeenCalled();
    });

    it('preserves registration availability failures', async () => {
      const error = new ServiceUnavailableException();

      registration.register.mockRejectedValue(error);

      await expect(controller.register(REGISTER_BODY))
        .rejects.toBe(error);

      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('preserves login credential failures without issuing cookies', async () => {
      const error = new UnauthorizedException(
        'Invalid authentication credentials.',
      );

      loginWorkflow.login.mockRejectedValue(error);

      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toBe(error);

      expect(cookies.set).not.toHaveBeenCalled();
      expect(revocations.revokeSession).not.toHaveBeenCalled();
    });

    it('preserves login availability failures without compensation', async () => {
      const error = new ServiceUnavailableException();

      loginWorkflow.login.mockRejectedValue(error);

      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toBe(error);

      expect(cookies.set).not.toHaveBeenCalled();
      expect(revocations.revokeSession).not.toHaveBeenCalled();
    });
  });

  describe('cookie delivery failure', () => {
    beforeEach(() => {
      cookies.set.mockImplementation(() => {
        throw new Error('synthetic-private-cookie-error');
      });
    });

    it('returns a sanitized service-unavailable error', async () => {
      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toMatchObject({
          message:
            'Authentication temporarily unavailable. Please try again.',
          status: 503,
        });
    });

    it('revokes only the newly created session', async () => {
      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(revocations.revokeSession).toHaveBeenCalledTimes(1);
      expect(revocations.revokeSession).toHaveBeenCalledWith(
        USER_ID,
        SESSION_ID,
      );
    });

    it('sanitizes errors even when session compensation fails', async () => {
      revocations.revokeSession.mockRejectedValue(
        new Error('synthetic-private-revocation-error'),
      );

      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toMatchObject({
          message:
            'Authentication temporarily unavailable. Please try again.',
          status: 503,
        });
    });

    it('waits for session compensation before rejecting', async () => {
      let complete!: () => void;

      const pending = new Promise<void>((resolve) => {
        complete = resolve;
      });

      revocations.revokeSession.mockReturnValue(pending);

      let settled = false;

      const outcome = controller.login(LOGIN_BODY, response)
        .then(
          () => {
            settled = true;
            return null;
          },
          (error: unknown) => {
            settled = true;
            return error;
          },
        );

      try {
        await Promise.resolve();
        await Promise.resolve();

        expect(revocations.revokeSession)
          .toHaveBeenCalledTimes(1);

        expect(settled).toBe(false);
      } finally {
        complete();
      }

      expect(await outcome)
        .toBeInstanceOf(ServiceUnavailableException);

      expect(settled).toBe(true);
    });

    it('does not retry login or cookie issuance after failure', async () => {
      await expect(controller.login(LOGIN_BODY, response))
        .rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(loginWorkflow.login).toHaveBeenCalledTimes(1);
      expect(cookies.set).toHaveBeenCalledTimes(1);
      expect(revocations.revokeSession).toHaveBeenCalledTimes(1);
    });
  });
});

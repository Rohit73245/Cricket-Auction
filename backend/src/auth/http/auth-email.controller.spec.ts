import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  describe,
  it,
  expect,
  beforeEach,
  vi,
} from 'vitest';

import {
  AuthEmailController,
} from './auth-email.controller.js';

import {
  EmailVerificationConsumptionService,
} from '../token/email-verification-consumption.service.js';

import {
  ResendVerificationWorkflowService,
  RESEND_VERIFICATION_RESPONSE,
} from '../workflow/resend-verification-workflow.service.js';

describe('AuthEmailController', () => {
  const TOKEN = Buffer.alloc(32, 7).toString('base64url');
  const EMAIL = 'player@example.com';

  const consume = vi.fn();
  const resend = vi.fn();

  let controller: AuthEmailController;

  beforeEach(() => {
    vi.resetAllMocks();

    consume.mockResolvedValue({ verified: true });

    resend.mockResolvedValue(
      RESEND_VERIFICATION_RESPONSE,
    );

    controller = new AuthEmailController(
      {
        consume,
      } as unknown as EmailVerificationConsumptionService,
      {
        resend,
      } as unknown as ResendVerificationWorkflowService,
    );
  });

  describe('verifyEmail', () => {
    it('delegates the exact token once', async () => {
      await controller.verifyEmail({ token: TOKEN });

      expect(consume).toHaveBeenCalledExactlyOnceWith(TOKEN);
      expect(resend).not.toHaveBeenCalled();
    });

    it('returns a frozen minimal response', async () => {
      const result = await controller.verifyEmail({
        token: TOKEN,
      });

      expect(result).toEqual({ verified: true });
      expect(Object.keys(result)).toEqual(['verified']);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it('does not expose internal verification metadata', async () => {
      consume.mockResolvedValue({
        verified: true,
        token: TOKEN,
        tokenHash: 'synthetic-hash',
        email: EMAIL,
        accessToken: 'synthetic-access',
        refreshToken: 'synthetic-refresh',
        userId: 'synthetic-user',
      });

      expect(
        await controller.verifyEmail({ token: TOKEN }),
      ).toEqual({ verified: true });
    });

    it('does not mutate the submitted DTO', async () => {
      const body = Object.freeze({ token: TOKEN });

      await controller.verifyEmail(body);

      expect(body).toEqual({ token: TOKEN });
    });

    it.each([
      new BadRequestException(
        'Invalid or expired authentication token.',
      ),
      new HttpException(
        'Too many authentication requests. Please try again.',
        429,
      ),
      new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      ),
    ])('preserves approved verification errors', async error => {
      consume.mockRejectedValue(error);

      await expect(
        controller.verifyEmail({ token: TOKEN }),
      ).rejects.toBe(error);

      expect(consume).toHaveBeenCalledTimes(1);
      expect(resend).not.toHaveBeenCalled();
    });

    it.each([
      undefined,
      null,
      {},
      { verified: false },
      { verified: 1 },
      { verified: 'true' },
    ])('fails closed on invalid service outcomes', async outcome => {
      consume.mockResolvedValue(outcome);

      await expect(
        controller.verifyEmail({ token: TOKEN }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('waits for consumption before confirming verification', async () => {
      let complete!: (value: { verified: true }) => void;

      consume.mockReturnValue(
        new Promise<{ verified: true }>(resolve => {
          complete = resolve;
        }),
      );

      let finished = false;

      const pending = controller.verifyEmail({
        token: TOKEN,
      }).then(result => {
        finished = true;
        return result;
      });

      await Promise.resolve();

      expect(finished).toBe(false);

      complete({ verified: true });

      expect(await pending).toEqual({ verified: true });
      expect(finished).toBe(true);
    });
  });

  describe('resendVerification', () => {
    it.each([
      EMAIL,
      'PLAYER@EXAMPLE.COM',
      '  Player@Example.COM  ',
    ])('delegates the submitted email unchanged', async email => {
      await controller.resendVerification({ email });

      expect(resend).toHaveBeenCalledExactlyOnceWith(email);
      expect(consume).not.toHaveBeenCalled();
    });

    it('returns the frozen generic response', async () => {
      const result = await controller.resendVerification({
        email: EMAIL,
      });

      expect(result).toEqual({
        message:
          'If an eligible account exists, a verification email will be sent.',
      });

      expect(Object.keys(result)).toEqual(['message']);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it.each([
      undefined,
      null,
      { kind: 'SENT' },
      { kind: 'COOLDOWN' },
      { kind: 'NOT_ELIGIBLE' },
      { kind: 'DELIVERY_FAILED' },
      {
        message: 'Account exists',
        email: EMAIL,
        token: TOKEN,
        userId: 'synthetic-user',
        tokenHash: 'synthetic-hash',
      },
    ])('never serializes internal workflow outcomes', async outcome => {
      resend.mockResolvedValue(outcome);

      const result = await controller.resendVerification({
        email: EMAIL,
      });

      expect(result).toEqual(RESEND_VERIFICATION_RESPONSE);
      expect(Object.keys(result)).toEqual(['message']);
      expect(JSON.stringify(result)).not.toContain(TOKEN);
      expect(JSON.stringify(result)).not.toContain(EMAIL);
    });

    it('does not mutate the submitted DTO', async () => {
      const body = Object.freeze({ email: EMAIL });

      await controller.resendVerification(body);

      expect(body).toEqual({ email: EMAIL });
    });

    it('waits for the workflow before returning', async () => {
      let complete!: (value: unknown) => void;

      resend.mockReturnValue(
        new Promise<unknown>(resolve => {
          complete = resolve;
        }),
      );

      let finished = false;

      const pending = controller.resendVerification({
        email: EMAIL,
      }).then(result => {
        finished = true;
        return result;
      });

      await Promise.resolve();

      expect(finished).toBe(false);

      complete(RESEND_VERIFICATION_RESPONSE);

      expect(await pending).toEqual(
        RESEND_VERIFICATION_RESPONSE,
      );

      expect(finished).toBe(true);
    });
  });
});

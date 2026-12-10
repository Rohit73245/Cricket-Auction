import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  EmailVerificationIssuanceService,
} from '../token/email-verification-issuance.service.js';

import {
  AuthEmailTemplateService,
} from './auth-email-template.service.js';

import {
  AuthEmailTransportService,
} from './auth-email-transport.service.js';

import {
  EmailVerificationDeliveryService,
} from './email-verification-delivery.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const EMAIL = 'synthetic@example.test';

const TOKEN = Buffer.alloc(
  32,
  42,
).toString('base64url');

const EXPIRES_AT =
  '2026-12-11T12:00:00.000Z';

const ISSUED = Object.freeze({
  kind: 'ISSUED' as const,
  userId: USER_ID,
  email: EMAIL,
  token: TOKEN,
  expiresAt: EXPIRES_AT,
});

const MESSAGE = Object.freeze({
  to: EMAIL,
  subject: 'Synthetic verification message',
  text: `Synthetic verification token: ${TOKEN}`,
});

const SENSITIVE_ERROR =
  `Synthetic failure ${EMAIL} ${TOKEN} smtp-password`;

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

function fixture() {
  const issue = vi.fn().mockResolvedValue(ISSUED);

  const build = vi.fn().mockReturnValue(MESSAGE);

  const send = vi.fn().mockResolvedValue(undefined);

  const service = new EmailVerificationDeliveryService(
    { issue } as unknown as EmailVerificationIssuanceService,
    { build } as unknown as AuthEmailTemplateService,
    { send } as unknown as AuthEmailTransportService,
  );

  return {
    service,
    issue,
    build,
    send,
  };
}

describe('EmailVerificationDeliveryService', () => {
  it('successfully delivers an issued verification token', async () => {
    const { service } = fixture();

    await expect(
      service.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'SENT',
    });
  });

  it('passes the trusted identity to issuance exactly once', async () => {
    const { service, issue } = fixture();

    await service.deliver(USER_ID);

    expect(issue).toHaveBeenCalledTimes(1);

    expect(issue).toHaveBeenCalledWith(USER_ID);
  });

  it('builds the correct purpose-specific email', async () => {
    const { service, build } = fixture();

    await service.deliver(USER_ID);

    expect(build).toHaveBeenCalledTimes(1);

    expect(build).toHaveBeenCalledWith(
      'EMAIL_VERIFICATION',
      {
        to: EMAIL,
        token: TOKEN,
        expiresAt: EXPIRES_AT,
      },
    );
  });

  it('passes the generated message to SMTP exactly once', async () => {
    const { service, send } = fixture();

    await service.deliver(USER_ID);

    expect(send).toHaveBeenCalledTimes(1);

    expect(send).toHaveBeenCalledWith(MESSAGE);
  });

  it('executes issuance, template creation and transport in order', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    await service.deliver(USER_ID);

    expect(
      issue.mock.invocationCallOrder[0],
    ).toBeLessThan(
      build.mock.invocationCallOrder[0],
    );

    expect(
      build.mock.invocationCallOrder[0],
    ).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
  });

  it('waits for issuance completion before building or sending', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    let resolveIssuance!: (
      value: typeof ISSUED,
    ) => void;

    issue.mockReturnValueOnce(
      new Promise<typeof ISSUED>((resolve) => {
        resolveIssuance = resolve;
      }),
    );

    const delivery = service.deliver(USER_ID);

    expect(issue).toHaveBeenCalledTimes(1);

    expect(build).not.toHaveBeenCalled();

    expect(send).not.toHaveBeenCalled();

    resolveIssuance(ISSUED);

    await expect(delivery).resolves.toEqual({
      kind: 'SENT',
    });

    expect(build).toHaveBeenCalledTimes(1);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits for SMTP acceptance before reporting SENT', async () => {
    const { service, send } = fixture();

    let resolveSend!: () => void;

    send.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
    );

    let settled = false;

    const delivery = service.deliver(USER_ID);

    const observation = delivery.then(() => {
      settled = true;
    });

    await Promise.resolve();

    expect(send).toHaveBeenCalledTimes(1);

    expect(settled).toBe(false);

    resolveSend();

    await expect(delivery).resolves.toEqual({
      kind: 'SENT',
    });

    await observation;

    expect(settled).toBe(true);
  });

  it.each([
    'NOT_ELIGIBLE',
    'COOLDOWN',
  ] as const)(
    'does not build or send when issuance returns %s',
    async (kind) => {
      const {
        service,
        issue,
        build,
        send,
      } = fixture();

      issue.mockResolvedValueOnce({ kind });

      await expect(
        service.deliver(USER_ID),
      ).resolves.toEqual({ kind });

      expect(build).not.toHaveBeenCalled();

      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    new Error(SENSITIVE_ERROR),
    new ServiceUnavailableException(SENSITIVE_ERROR),
    SENSITIVE_ERROR,
    { password: 'synthetic-secret' },
    null,
    undefined,
  ])(
    'sanitizes rejected issuance errors',
    async (failure) => {
      const {
        service,
        issue,
        build,
        send,
      } = fixture();

      issue.mockRejectedValueOnce(failure);

      await expect(
        service.deliver(USER_ID),
      ).rejects.toMatchObject({
        status: 503,
        message: UNAVAILABLE,
      });

      expect(build).not.toHaveBeenCalled();

      expect(send).not.toHaveBeenCalled();
    },
  );

  it('sanitizes synchronous issuance exceptions', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    issue.mockImplementationOnce(() => {
      throw new Error(SENSITIVE_ERROR);
    });

    await expect(
      service.deliver(USER_ID),
    ).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(build).not.toHaveBeenCalled();

    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNKNOWN' },
    { kind: 'SENT' },
    { kind: 'DELIVERY_FAILED' },
  ])(
    'rejects unexpected issuance outcomes',
    async (outcome) => {
      const {
        service,
        issue,
        build,
        send,
      } = fixture();

      issue.mockResolvedValueOnce(outcome);

      await expect(
        service.deliver(USER_ID),
      ).rejects.toMatchObject({
        status: 503,
        message: UNAVAILABLE,
      });

      expect(build).not.toHaveBeenCalled();

      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    new Error(SENSITIVE_ERROR),
    new ServiceUnavailableException(SENSITIVE_ERROR),
    SENSITIVE_ERROR,
    { password: 'synthetic-secret' },
    null,
    undefined,
  ])(
    'returns a sanitized delivery failure when template creation fails',
    async (failure) => {
      const {
        service,
        issue,
        build,
        send,
      } = fixture();

      build.mockImplementationOnce(() => {
        throw failure;
      });

      await expect(
        service.deliver(USER_ID),
      ).resolves.toEqual({
        kind: 'DELIVERY_FAILED',
      });

      expect(issue).toHaveBeenCalledTimes(1);

      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    new Error(SENSITIVE_ERROR),
    new ServiceUnavailableException(SENSITIVE_ERROR),
    SENSITIVE_ERROR,
    { password: 'synthetic-secret' },
    null,
    undefined,
  ])(
    'returns a sanitized delivery failure when SMTP rejects',
    async (failure) => {
      const {
        service,
        issue,
        build,
        send,
      } = fixture();

      send.mockRejectedValueOnce(failure);

      await expect(
        service.deliver(USER_ID),
      ).resolves.toEqual({
        kind: 'DELIVERY_FAILED',
      });

      expect(issue).toHaveBeenCalledTimes(1);

      expect(build).toHaveBeenCalledTimes(1);

      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it('handles synchronous SMTP exceptions safely', async () => {
    const { service, send } = fixture();

    send.mockImplementationOnce(() => {
      throw new Error(SENSITIVE_ERROR);
    });

    await expect(
      service.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'DELIVERY_FAILED',
    });
  });

  it('does not automatically issue or send another token after failure', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    send.mockRejectedValueOnce(
      new Error(SENSITIVE_ERROR),
    );

    await service.deliver(USER_ID);

    expect(issue).toHaveBeenCalledTimes(1);

    expect(build).toHaveBeenCalledTimes(1);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('honors cooldown after a previous delivery failure', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    send.mockRejectedValueOnce(
      new Error(SENSITIVE_ERROR),
    );

    await expect(
      service.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'DELIVERY_FAILED',
    });

    issue.mockResolvedValueOnce({
      kind: 'COOLDOWN',
    });

    await expect(
      service.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'COOLDOWN',
    });

    expect(issue).toHaveBeenCalledTimes(2);

    expect(build).toHaveBeenCalledTimes(1);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('permits a later eligible replacement after delivery failure', async () => {
    const {
      service,
      issue,
      build,
      send,
    } = fixture();

    send.mockRejectedValueOnce(
      new Error(SENSITIVE_ERROR),
    );

    await service.deliver(USER_ID);

    const replacement = Buffer.alloc(
      32,
      43,
    ).toString('base64url');

    issue.mockResolvedValueOnce({
      ...ISSUED,
      token: replacement,
    });

    await expect(
      service.deliver(USER_ID),
    ).resolves.toEqual({
      kind: 'SENT',
    });

    expect(build).toHaveBeenLastCalledWith(
      'EMAIL_VERIFICATION',
      {
        to: EMAIL,
        token: replacement,
        expiresAt: EXPIRES_AT,
      },
    );

    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    'SENT',
    'NOT_ELIGIBLE',
    'COOLDOWN',
    'DELIVERY_FAILED',
  ] as const)(
    'returns only an immutable internal outcome for %s',
    async (kind) => {
      const {
        service,
        issue,
        send,
      } = fixture();

      if (
        kind === 'NOT_ELIGIBLE' ||
        kind === 'COOLDOWN'
      ) {
        issue.mockResolvedValueOnce({ kind });
      }

      if (kind === 'DELIVERY_FAILED') {
        send.mockRejectedValueOnce(
          new Error(SENSITIVE_ERROR),
        );
      }

      const result = await service.deliver(USER_ID);

      expect(result).toEqual({ kind });

      expect(Object.isFrozen(result)).toBe(true);

      expect(Object.keys(result)).toEqual(['kind']);

      const serialized = JSON.stringify(result);

      expect(serialized).not.toContain(TOKEN);

      expect(serialized).not.toContain(EMAIL);

      expect(serialized).not.toContain(USER_ID);

      expect(serialized).not.toContain(EXPIRES_AT);

      expect(serialized).not.toContain('smtp-password');
    },
  );

  it('does not mutate issued token metadata', async () => {
    const { service } = fixture();

    const snapshot = { ...ISSUED };

    await service.deliver(USER_ID);

    expect(ISSUED).toEqual(snapshot);
  });

  it('does not mutate the generated email message', async () => {
    const { service } = fixture();

    const snapshot = { ...MESSAGE };

    await service.deliver(USER_ID);

    expect(MESSAGE).toEqual(snapshot);
  });

  it('does not log raw delivery errors', async () => {
    const { service, send } = fixture();

    const errorSpy = vi.spyOn(
      console,
      'error',
    ).mockImplementation(() => undefined);

    const logSpy = vi.spyOn(
      console,
      'log',
    ).mockImplementation(() => undefined);

    const warnSpy = vi.spyOn(
      console,
      'warn',
    ).mockImplementation(() => undefined);

    try {
      send.mockRejectedValueOnce(
        new Error(SENSITIVE_ERROR),
      );

      await service.deliver(USER_ID);

      expect(errorSpy).not.toHaveBeenCalled();

      expect(logSpy).not.toHaveBeenCalled();

      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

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

import nodemailer from 'nodemailer';

import type {
  AuthConfig,
  SmtpConfig,
} from '../../config/auth.config.js';

import {
  AuthEmailTransportService,
  type AuthEmailMessage,
} from './auth-email-transport.service.js';

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

const SMTP: SmtpConfig = Object.freeze({
  host: 'smtp.example.test',
  port: 587,
  secure: false,
  user: 'synthetic-user',
  password: 'synthetic-password',
  from: 'auth@example.test',
});

const MESSAGE: AuthEmailMessage = Object.freeze({
  to: 'recipient@example.test',
  subject: 'Verify your email',
  text: 'Synthetic authentication message.',
});

const UNAVAILABLE =
  'Email delivery temporarily unavailable. Please try again.';

function fixture(
  smtp: SmtpConfig | null = SMTP,
) {
  const sendMail = vi.fn().mockResolvedValue({
    accepted: [MESSAGE.to],
    rejected: [],
  });

  const createTransport = vi.mocked(
    nodemailer.createTransport,
  );

  createTransport.mockReturnValue(
    { sendMail } as unknown as ReturnType<
      typeof nodemailer.createTransport
    >,
  );

  const config = {
    smtp,
  } as AuthConfig;

  return {
    service: new AuthEmailTransportService(config),
    createTransport,
    sendMail,
  };
}

describe('AuthEmailTransportService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('does not initialize SMTP during construction', () => {
    const f = fixture();

    expect(
      f.createTransport,
    ).not.toHaveBeenCalled();

    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it('requires STARTTLS for non-implicit TLS connections', async () => {
    const f = fixture();

    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: SMTP.host,
        port: 587,
        secure: false,
        requireTLS: true,
        ignoreTLS: false,
        tls: {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        },
      }),
    );
  });

  it('supports implicit TLS without disabling certificate checks', async () => {
    const f = fixture({
      ...SMTP,
      secure: true,
      port: 465,
    });

    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 465,
        secure: true,
        requireTLS: false,
        ignoreTLS: false,
        tls: {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        },
      }),
    );
  });

  it('uses bounded SMTP connection and inactivity timeouts', async () => {
    const f = fixture();

    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        dnsTimeout: 10000,
      }),
    );
  });

  it('disables debugging, pooling and external content access', async () => {
    const f = fixture();

    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        pool: false,
        logger: false,
        debug: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
  });

  it('uses only the configured SMTP credentials', async () => {
    const f = fixture();

    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          user: SMTP.user,
          pass: SMTP.password,
        },
      }),
    );
  });

  it('sends exactly one plain-text message to one recipient', async () => {
    const f = fixture();

    await expect(
      f.service.send(MESSAGE),
    ).resolves.toBeUndefined();

    expect(f.sendMail).toHaveBeenCalledExactlyOnceWith({
      from: SMTP.from,
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      text: MESSAGE.text,
      envelope: {
        from: SMTP.from,
        to: [MESSAGE.to],
      },
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  });

  it('reuses the initialized transporter', async () => {
    const f = fixture();

    await f.service.send(MESSAGE);
    await f.service.send(MESSAGE);

    expect(f.createTransport).toHaveBeenCalledTimes(1);
    expect(f.sendMail).toHaveBeenCalledTimes(2);
  });

  it('reuses the transporter during concurrent sends', async () => {
    const f = fixture();

    await Promise.all(
      Array.from(
        { length: 10 },
        () => f.service.send(MESSAGE),
      ),
    );

    expect(f.createTransport).toHaveBeenCalledTimes(1);
    expect(f.sendMail).toHaveBeenCalledTimes(10);
  });

  it('fails safely when SMTP is not configured', async () => {
    const f = fixture(null);

    await expect(
      f.service.send(MESSAGE),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    { host: '' },
    { host: 'smtp host' },
    { host: 'https://smtp.example.test' },
    { host: 'smtp@example.test' },
    { host: 'smtp.example.test/path' },
    { host: 'smtp.example.test?query' },
    { port: 0 },
    { port: -1 },
    { port: 65536 },
    { port: 587.5 },
    { port: NaN },
    { secure: 'false' },
    { user: '' },
    { user: '   ' },
    { password: '' },
    { password: '   ' },
    { from: 'invalid' },
    { from: 'Name <auth@example.test>' },
    { from: 'a@example.test,b@example.test' },
    { from: 'auth@example.test\r\nBcc: x@example.test' },
  ])('rejects invalid SMTP configuration %#', async (patch) => {
    const f = fixture({
      ...SMTP,
      ...patch,
    } as SmtpConfig);

    await expect(
      f.service.send(MESSAGE),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'invalid',
    'recipient',
    'recipient@example',
    'recipient@example.test ',
    ' recipient@example.test',
    'Name <recipient@example.test>',
    'a@example.test,b@example.test',
    'a@example.test;b@example.test',
    'a@example.test\r\nBcc: b@example.test',
    'a@example.test\n',
    'a@example.test\0',
    'a'.repeat(250) + '@example.test',
    null,
    undefined,
    123,
    ['recipient@example.test'],
  ])('rejects invalid recipients %#', async (to) => {
    const f = fixture();

    await expect(
      f.service.send({
        ...MESSAGE,
        to,
      } as AuthEmailMessage),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '   ',
    'Subject\r\nBcc: b@example.test',
    'Subject\n',
    'Subject\0',
    'Subject\t',
    'Subject\x7f',
    'a'.repeat(201),
    null,
    undefined,
    123,
  ])('rejects invalid subject headers %#', async (subject) => {
    const f = fixture();

    await expect(
      f.service.send({
        ...MESSAGE,
        subject,
      } as AuthEmailMessage),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '   ',
    'Message\0',
    'a'.repeat(20001),
    null,
    undefined,
    123,
  ])('rejects invalid message bodies %#', async (text) => {
    const f = fixture();

    await expect(
      f.service.send({
        ...MESSAGE,
        text,
      } as AuthEmailMessage),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
  ])('rejects malformed message objects %#', async (message) => {
    const f = fixture();

    await expect(
      f.service.send(message as AuthEmailMessage),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.createTransport).not.toHaveBeenCalled();
  });

  it('accepts valid multiline plain-text messages', async () => {
    const f = fixture();

    await expect(
      f.service.send({
        ...MESSAGE,
        text: 'First line.\n\nSecond line.',
      }),
    ).resolves.toBeUndefined();
  });

  it('accepts exact subject and body length boundaries', async () => {
    const f = fixture();

    await expect(
      f.service.send({
        ...MESSAGE,
        subject: 'a'.repeat(200),
        text: 'b'.repeat(20000),
      }),
    ).resolves.toBeUndefined();
  });

  it.each([
    null,
    undefined,
    {},
    { accepted: [], rejected: [] },
    {
      accepted: ['different@example.test'],
      rejected: [],
    },
    {
      accepted: [MESSAGE.to, 'extra@example.test'],
      rejected: [],
    },
    {
      accepted: [MESSAGE.to],
      rejected: [MESSAGE.to],
    },
    {
      accepted: MESSAGE.to,
      rejected: [],
    },
    {
      accepted: [{ address: MESSAGE.to }],
      rejected: [],
    },
    {
      accepted: [MESSAGE.to],
      rejected: null,
    },
    {
      accepted: [MESSAGE.to],
    },
  ])('rejects unexpected SMTP acceptance results %#', async (result) => {
    const f = fixture();

    f.sendMail.mockResolvedValue(result);

    await expect(
      f.service.send(MESSAGE),
    ).rejects.toThrow(UNAVAILABLE);
  });

  it('sanitizes transporter initialization failures', async () => {
    const f = fixture();

    f.createTransport.mockImplementationOnce(() => {
      throw new Error('PRIVATE_SMTP_PASSWORD');
    });

    const error = await f.service.send(
      MESSAGE,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect((error as Error).message).toBe(
      UNAVAILABLE,
    );

    expect(
      (error as ServiceUnavailableException).getStatus(),
    ).toBe(503);

    expect(f.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    new Error('PRIVATE_SMTP_RESPONSE'),
    'PRIVATE_SMTP_REJECTION',
    {
      message: 'PRIVATE_SMTP_CREDENTIALS',
      code: 'EAUTH',
    },
  ])('sanitizes SMTP delivery failures %#', async (failure) => {
    const f = fixture();

    f.sendMail.mockRejectedValue(failure);

    const error = await f.service.send(
      MESSAGE,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect((error as Error).message).toBe(
      UNAVAILABLE,
    );

    expect(
      (error as ServiceUnavailableException).getStatus(),
    ).toBe(503);
  });

  it('does not automatically retry failed delivery', async () => {
    const f = fixture();

    f.sendMail.mockRejectedValueOnce(
      new Error('Synthetic timeout'),
    );

    await expect(
      f.service.send(MESSAGE),
    ).rejects.toThrow(UNAVAILABLE);

    expect(f.sendMail).toHaveBeenCalledTimes(1);
  });

  it('allows a later explicit send after a delivery failure', async () => {
    const f = fixture();

    f.sendMail.mockRejectedValueOnce(
      new Error('Synthetic failure'),
    );

    await expect(
      f.service.send(MESSAGE),
    ).rejects.toThrow(UNAVAILABLE);

    await expect(
      f.service.send(MESSAGE),
    ).resolves.toBeUndefined();

    expect(f.createTransport).toHaveBeenCalledTimes(1);
    expect(f.sendMail).toHaveBeenCalledTimes(2);
  });

  it('returns no SMTP metadata to the caller', async () => {
    const f = fixture();

    f.sendMail.mockResolvedValue({
      accepted: [MESSAGE.to],
      rejected: [],
      messageId: 'synthetic-message-id',
      response: 'synthetic-server-response',
      envelope: {
        from: SMTP.from,
        to: [MESSAGE.to],
      },
    });

    await expect(
      f.service.send(MESSAGE),
    ).resolves.toBeUndefined();
  });
});

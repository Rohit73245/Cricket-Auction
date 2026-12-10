import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import nodemailer from 'nodemailer';

import type {
  Transporter,
} from 'nodemailer';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

export interface AuthEmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export const AUTH_EMAIL_TRANSPORT_POLICY =
  Object.freeze({
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    dnsTimeout: 10000,
    maxRecipientLength: 254,
    maxSubjectLength: 200,
    maxTextLength: 20000,
  });

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Email delivery temporarily unavailable. Please try again.',
  );
}

function isSingleMailbox(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <=
      AUTH_EMAIL_TRANSPORT_POLICY.maxRecipientLength &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/
      .test(value)
  );
}

@Injectable()
export class AuthEmailTransportService {
  private transporter: Transporter | null = null;

  constructor(
    @Inject(AUTH_CONFIG)
    private readonly config: AuthConfig,
  ) {}

  private getTransporter(): Transporter {
    if (this.transporter !== null) {
      return this.transporter;
    }

    const smtp = this.config.smtp;

    if (smtp === null) {
      throw unavailable();
    }

    if (
      typeof smtp.host !== 'string' ||
      !smtp.host ||
      /[\s\/\\@?#]/.test(smtp.host) ||
      !Number.isSafeInteger(smtp.port) ||
      smtp.port < 1 ||
      smtp.port > 65535 ||
      typeof smtp.secure !== 'boolean' ||
      typeof smtp.user !== 'string' ||
      !smtp.user.trim() ||
      typeof smtp.password !== 'string' ||
      !smtp.password.trim() ||
      !isSingleMailbox(smtp.from)
    ) {
      throw unavailable();
    }

    this.transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,

      // Require STARTTLS when implicit TLS is not used.
      requireTLS: !smtp.secure,
      ignoreTLS: false,

      auth: {
        user: smtp.user,
        pass: smtp.password,
      },

      tls: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },

      pool: false,

      connectionTimeout:
        AUTH_EMAIL_TRANSPORT_POLICY.connectionTimeout,

      greetingTimeout:
        AUTH_EMAIL_TRANSPORT_POLICY.greetingTimeout,

      socketTimeout:
        AUTH_EMAIL_TRANSPORT_POLICY.socketTimeout,

      dnsTimeout:
        AUTH_EMAIL_TRANSPORT_POLICY.dnsTimeout,

      logger: false,
      debug: false,

      disableFileAccess: true,
      disableUrlAccess: true,
    });

    return this.transporter;
  }

  /**
   * Sends an internal authentication message to one mailbox.
   * SMTP acceptance does not guarantee inbox delivery.
   *
   * Never return transport metadata or raw SMTP exceptions
   * to the caller.
   */
  async send(
    message: AuthEmailMessage,
  ): Promise<void> {
    try {
      if (
        !message ||
        !isSingleMailbox(message.to) ||
        typeof message.subject !== 'string' ||
        !message.subject.trim() ||
        message.subject.length >
          AUTH_EMAIL_TRANSPORT_POLICY.maxSubjectLength ||
        /[\x00-\x1f\x7f]/.test(message.subject) ||
        typeof message.text !== 'string' ||
        !message.text.trim() ||
        message.text.length >
          AUTH_EMAIL_TRANSPORT_POLICY.maxTextLength ||
        message.text.includes('\0')
      ) {
        throw unavailable();
      }

      const transporter = this.getTransporter();

      const smtp = this.config.smtp;

      if (smtp === null) {
        throw unavailable();
      }

      const result = await transporter.sendMail({
        from: smtp.from,
        to: message.to,
        subject: message.subject,
        text: message.text,

        envelope: {
          from: smtp.from,
          to: [message.to],
        },

        disableFileAccess: true,
        disableUrlAccess: true,
      });

      if (
        !result ||
        !Array.isArray(result.accepted) ||
        result.accepted.length !== 1 ||
        typeof result.accepted[0] !== 'string' ||
        result.accepted[0] !== message.to ||
        !Array.isArray(result.rejected) ||
        result.rejected.length !== 0
      ) {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }
  }
}

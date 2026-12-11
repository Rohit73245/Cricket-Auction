import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  PasswordResetIssuanceService,
} from '../token/password-reset-issuance.service.js';

import {
  AuthEmailTemplateService,
} from './auth-email-template.service.js';

import {
  AuthEmailTransportService,
} from './auth-email-transport.service.js';

export type PasswordResetDeliveryResult =
  | Readonly<{ kind: 'SENT' }>
  | Readonly<{ kind: 'NOT_ELIGIBLE' }>
  | Readonly<{ kind: 'COOLDOWN' }>
  | Readonly<{ kind: 'DELIVERY_FAILED' }>;

const UNAVAILABLE_MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

/**
 * Internal password reset email delivery orchestration.
 *
 * Callers must supply a trusted account identity and enforce
 * applicable request authorization and rate limits.
 *
 * Internal outcomes must not be exposed directly through
 * public forgot-password endpoints.
 */
@Injectable()
export class PasswordResetDeliveryService {
  constructor(
    @Inject(PasswordResetIssuanceService)
    private readonly issuance: PasswordResetIssuanceService,

    @Inject(AuthEmailTemplateService)
    private readonly templates: AuthEmailTemplateService,

    @Inject(AuthEmailTransportService)
    private readonly transport: AuthEmailTransportService,
  ) {}

  async deliver(
    userId: unknown,
  ): Promise<PasswordResetDeliveryResult> {
    try {
      // The issuance service resolves only after its
      // database transaction has successfully committed.
      const issued = await this.issuance.issue(userId);

      if (issued.kind === 'NOT_ELIGIBLE') {
        return Object.freeze({
          kind: 'NOT_ELIGIBLE' as const,
        });
      }

      if (issued.kind === 'COOLDOWN') {
        return Object.freeze({
          kind: 'COOLDOWN' as const,
        });
      }

      if (issued.kind !== 'ISSUED') {
        throw new ServiceUnavailableException(
          UNAVAILABLE_MESSAGE,
        );
      }

      try {
        const message = this.templates.build(
          'PASSWORD_RESET',
          {
            to: issued.email,
            token: issued.token,
            expiresAt: issued.expiresAt,
          },
        );

        // SMTP must remain outside the database transaction.
        await this.transport.send(message);
      } catch {
        // Issuance is already committed. Do not attempt
        // unsafe compensation or invalidate newer tokens.
        // A subsequent eligible reset request can issue a replacement.
        //
        // Never expose or log raw delivery errors, recipients,
        // message contents, plaintext tokens or credentials.
        return Object.freeze({
          kind: 'DELIVERY_FAILED' as const,
        });
      }

      return Object.freeze({
        kind: 'SENT' as const,
      });
    } catch {
      // Never propagate raw persistence or issuance errors.
      throw new ServiceUnavailableException(
        UNAVAILABLE_MESSAGE,
      );
    }
  }
}

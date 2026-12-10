import {
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  AccountCreationService,
} from '../account/account-creation.service.js';

import {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

@Injectable()
export class RegistrationWorkflowService {
  private readonly logger = new Logger(
    RegistrationWorkflowService.name,
  );

  constructor(
    @Inject(AccountCreationService)
    private readonly accountCreation: AccountCreationService,

    @Inject(EmailVerificationDeliveryService)
    private readonly delivery: EmailVerificationDeliveryService,
  ) {}

  /**
   * Creates an unverified password account, then attempts
   * verification email delivery after account persistence.
   *
   * Delivery failure cannot undo successful registration.
   * No session, auction permission or plaintext token is
   * returned by this workflow.
   */
  async register(
    input: RegisterDto,
  ): Promise<OwnAccountResponse> {
    const account =
      await this.accountCreation.createPasswordAccount(input);

    try {
      const result = await this.delivery.deliver(account.id);

      if (result.kind !== 'SENT') {
        this.reportDeliveryFailure();
      }
    } catch {
      this.reportDeliveryFailure();
    }

    return account;
  }

  private reportDeliveryFailure(): void {
    try {
      this.logger.warn(
        'Registration verification email was not confirmed.',
      );
    } catch {
      // Logging failure must not change committed registration.
    }
  }
}

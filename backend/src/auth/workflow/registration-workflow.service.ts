import { Injectable } from '@nestjs/common';

import {
  AccountCreationService,
} from '../account/account-creation.service.js';

import type {
  OwnAccountResponse,
} from '../account/account-selection.policy.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

@Injectable()
export class RegistrationWorkflowService {
  constructor(
    private readonly accountCreation: AccountCreationService,
  ) {}

  /**
   * Internal password registration workflow.
   *
   * The caller supplies a validated registration DTO.
   * Account creation independently validates the account
   * fields and preserves the existing persistence policy.
   *
   * Creates an email-unverified account only.
   * Does not issue sessions or tokens, send email,
   * grant auction permissions or define a public
   * HTTP registration response.
   */
  async register(
    input: RegisterDto,
  ): Promise<OwnAccountResponse> {
    return this.accountCreation.createPasswordAccount(input);
  }
}

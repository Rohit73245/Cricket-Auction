import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  normalizeLoginIdentifier,
} from '../validation/login-identifier.policy.js';

import {
  AUTHENTICATION_ACCOUNT_SELECT,
  OWN_ACCOUNT_SELECT,
  PARTICIPANT_IDENTITY_SELECT,
  toOwnAccountResponse,
  toParticipantIdentityResponse,
  type AuthenticationAccountRecord,
  type OwnAccountResponse,
  type ParticipantIdentityResponse,
} from './account-selection.policy.js';



import { isValidUserId } from './account-id.policy.js';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountLookupService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal authentication only.
   * Never serialize the returned credential record.
   */
  async findForAuthentication(
    identifier: unknown,
  ): Promise<AuthenticationAccountRecord | null> {
    const normalized =
      normalizeLoginIdentifier(identifier);

    if (normalized === null) {
      return null;
    }

    const where =
      normalized.type === 'EMAIL'
        ? { email: normalized.value }
        : { usernameNormalized: normalized.value };

    try {
      return await this.prisma.user.findUnique({
        where,
        select: AUTHENTICATION_ACCOUNT_SELECT,
      });
    } catch {
      throw unavailable();
    }
  }

  /**
   * The caller must authorize access to the account.
   * This method does not enforce account ownership.
   */
  async findOwnAccountById(
    id: unknown,
  ): Promise<OwnAccountResponse | null> {
    if (!isValidUserId(id)) {
      return null;
    }

    try {
      const account =
        await this.prisma.user.findUnique({
          where: { id: id.toLowerCase() },
          select: OWN_ACCOUNT_SELECT,
        });

      return account === null
        ? null
        : toOwnAccountResponse(account);
    } catch {
      throw unavailable();
    }
  }

  /**
   * The caller must authorize participant visibility.
   */
  async findParticipantIdentityById(
    id: unknown,
  ): Promise<ParticipantIdentityResponse | null> {
    if (!isValidUserId(id)) {
      return null;
    }

    try {
      const account =
        await this.prisma.user.findUnique({
          where: { id: id.toLowerCase() },
          select: PARTICIPANT_IDENTITY_SELECT,
        });

      return account === null
        ? null
        : toParticipantIdentityResponse(account);
    } catch {
      throw unavailable();
    }
  }
}

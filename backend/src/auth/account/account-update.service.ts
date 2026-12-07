import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  normalizeFullName,
} from '../validation/account-validation.policy.js';

import {
  OWN_ACCOUNT_SELECT,
  toOwnAccountResponse,
  type OwnAccountResponse,
} from './account-selection.policy.js';



import { isValidUserId } from './account-id.policy.js';

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountUpdateService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal profile update.
   *
   * The caller must authorize account ownership.
   * This method does not grant authorization.
   *
   * Credential, username, verification and permission
   * changes require separate dedicated workflows.
   */
  async updateFullName(
    userId: unknown,
    fullName: unknown,
  ): Promise<OwnAccountResponse | null> {
    const normalizedName = normalizeFullName(fullName);

    if (
      !isValidUserId(userId) ||
      normalizedName === null
    ) {
      throw new BadRequestException(
        'Invalid authentication request.',
      );
    }

    let account;

    try {
      account = await this.prisma.user.update({
        where: {
          id: userId.toLowerCase(),
        },
        data: {
          fullName: normalizedName,
        },
        select: OWN_ACCOUNT_SELECT,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        return null;
      }

      throw unavailable();
    }

    try {
      return toOwnAccountResponse(account);
    } catch {
      throw unavailable();
    }
  }
}

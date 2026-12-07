import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import type {
  RegisterDto,
} from '../dto/register.dto.js';

import {
  normalizeFullName,
  normalizeUsername,
  normalizeEmail,
  isValidUsername,
  passwordsMatch,
} from '../validation/account-validation.policy.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import {
  OWN_ACCOUNT_SELECT,
  toOwnAccountResponse,
  type OwnAccountResponse,
} from './account-selection.policy.js';

function invalidRequest(): BadRequestException {
  return new BadRequestException(
    'Invalid authentication request.',
  );
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class AccountCreationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHash: PasswordHashService,
  ) {}

  /**
   * Internal account creation.
   *
   * Does not issue sessions, send email, grant auction
   * permissions or define public registration responses.
   */
  async createPasswordAccount(
    input: RegisterDto,
  ): Promise<OwnAccountResponse> {
    if (
      input === null ||
      typeof input !== 'object' ||
      Array.isArray(input)
    ) {
      throw invalidRequest();
    }

    const {
      fullName: rawFullName,
      username,
      email: rawEmail,
      password,
      confirmPassword,
    } = input;

    const fullName = normalizeFullName(rawFullName);
    const usernameNormalized = normalizeUsername(username);
    const email = normalizeEmail(rawEmail);

    if (
      fullName === null ||
      usernameNormalized === null ||
      email === null ||
      !isValidUsername(username) ||
      !passwordsMatch(password, confirmPassword)
    ) {
      throw invalidRequest();
    }

    let encodedHash: string;

    try {
      encodedHash =
        await this.passwordHash.hashPassword(password);

      if (!isSupportedPasswordHash(encodedHash)) {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }

    const data = {
      fullName,
      username,
      usernameNormalized,
      email,
      passwordHash: encodedHash,
      emailVerifiedAt: null,
    } satisfies Prisma.UserCreateInput;

    try {
      const account = await this.prisma.user.create({
        data,
        select: OWN_ACCOUNT_SELECT,
      });

      return toOwnAccountResponse(account);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Unable to create account with the supplied details.',
        );
      }

      throw unavailable();
    }
  }
}

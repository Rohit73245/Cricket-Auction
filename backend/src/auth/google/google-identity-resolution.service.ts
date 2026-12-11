import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import { isValidUserId } from '../account/account-id.policy.js';

import { normalizeEmail } from '../validation/account-validation.policy.js';

import {
  isValidGoogleSubject,
} from './google-credential.policy.js';

export type GoogleIdentityResolution =
  | Readonly<{
      status: 'EXISTING_IDENTITY';
      userId: string;
    }>
  | Readonly<{
      status: 'EMAIL_CONFLICT';
    }>
  | Readonly<{
      status: 'REGISTRATION_REQUIRED';
    }>;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class GoogleIdentityResolutionService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal identity resolution only.
   *
   * The caller must verify the Google credential and
   * consume its server-side challenge before calling.
   *
   * Results are advisory until revalidated during the
   * account creation or session creation transaction.
   *
   * Never expose these internal results directly over HTTP.
   */
  async resolve(
    subject: unknown,
    email: unknown,
  ): Promise<GoogleIdentityResolution> {
    const normalizedEmail = normalizeEmail(email);

    if (
      !isValidGoogleSubject(subject) ||
      normalizedEmail === null
    ) {
      throw new UnauthorizedException(
        'Invalid authentication credentials.',
      );
    }

    try {
      const identity = await this.prisma.authIdentity.findUnique({
        where: {
          provider_providerUserId: {
            provider: 'GOOGLE',
            providerUserId: subject,
          },
        },
        select: {
          userId: true,
        },
      });

      if (identity !== null) {
        if (!isValidUserId(identity.userId)) {
          throw unavailable();
        }

        return Object.freeze({
          status: 'EXISTING_IDENTITY',
          userId: identity.userId.toLowerCase(),
        } as const);
      }

      const account = await this.prisma.user.findUnique({
        where: {
          email: normalizedEmail,
        },
        select: {
          id: true,
        },
      });

      if (account !== null) {
        if (!isValidUserId(account.id)) {
          throw unavailable();
        }

        return Object.freeze({
          status: 'EMAIL_CONFLICT',
        } as const);
      }

      return Object.freeze({
        status: 'REGISTRATION_REQUIRED',
      } as const);
    } catch {
      throw unavailable();
    }
  }
}

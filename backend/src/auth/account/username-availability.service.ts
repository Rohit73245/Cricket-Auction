import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  normalizeUsername,
} from '../validation/account-validation.policy.js';

export type UsernameAvailabilityResponse = Readonly<{
  available: boolean;
}>;

@Injectable()
export class UsernameAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async check(
    username: unknown,
  ): Promise<UsernameAvailabilityResponse> {
    const normalized = normalizeUsername(username);

    if (
      normalized === null ||
      /[^A-Za-z0-9_.-]/u.test(normalized)
    ) {
      throw new BadRequestException(
        'Invalid authentication request.',
      );
    }

    try {
      const existing = await this.prisma.user.findUnique({
        where: {
          usernameNormalized: normalized,
        },
        select: {
          id: true,
        },
      });

      return Object.freeze({
        available: existing === null,
      });
    } catch {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      );
    }
  }
}

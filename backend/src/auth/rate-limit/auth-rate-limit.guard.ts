import {
  BadRequestException,
  Injectable,
  Inject,
  InternalServerErrorException,
  type ExecutionContext,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';

import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';

import { isIP } from 'node:net';

@Injectable()
export class AuthRateLimitGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions()
    options: ThrottlerModuleOptions,

    @InjectThrottlerStorage()
    storage: ThrottlerStorage,

    @Inject(Reflector)
    reflector: Reflector,
  ) {
    super(options, storage, reflector);
  }

  override async canActivate(
    context: ExecutionContext,
  ): Promise<boolean> {
    if (context.getType() !== 'http') {
      throw new InternalServerErrorException(
        'Invalid authentication request context.',
      );
    }

    return super.canActivate(context);
  }

  protected override async getTracker(
    request: Record<string, unknown>,
  ): Promise<string> {
    const ip = request['ip'];

    if (
      typeof ip !== 'string' ||
      isIP(ip) === 0
    ) {
      throw new BadRequestException(
        'Invalid client network address.',
      );
    }

    // Use Express's resolved client IP.
    // Never read forwarding headers directly.
    // The parent guard also normalizes IPv6 addresses.
    return super.getTracker(request);
  }
}

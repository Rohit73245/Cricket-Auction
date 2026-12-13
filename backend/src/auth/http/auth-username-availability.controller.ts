import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';

import type {
  UsernameAvailabilityDto,
} from '../dto/username-availability.dto.js';

import {
  UsernameAvailabilityService,
  type UsernameAvailabilityResponse,
} from '../account/username-availability.service.js';

import {
  AuthBody,
} from '../validation/auth-body.decorator.js';

import {
  AuthRateLimit,
} from '../rate-limit/auth-rate-limit.decorator.js';

import {
  AuthOriginGuard,
} from './auth-origin.guard.js';

@Controller('auth')
@UseGuards(AuthOriginGuard)
export class AuthUsernameAvailabilityController {
  constructor(
    private readonly availability: UsernameAvailabilityService,
  ) {}

  @Post('username-availability')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AuthRateLimit('usernameAvailability')
  async check(
    @AuthBody('USERNAME_AVAILABILITY')
    body: UsernameAvailabilityDto,
  ): Promise<UsernameAvailabilityResponse> {
    const result = await this.availability.check(
      body.username,
    );

    return Object.freeze({
      available: result.available,
    });
  }
}

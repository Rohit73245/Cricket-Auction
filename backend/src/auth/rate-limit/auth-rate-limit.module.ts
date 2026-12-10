import { Module } from '@nestjs/common';

import {
  ThrottlerModule,
  getStorageToken,
} from '@nestjs/throttler';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  createAuthRateLimitOptions,
} from './auth-rate-limit.config.js';

import {
  SessionRefreshRateLimitService,
} from './session-refresh-rate-limit.service.js';

import {
  AccountEmailRateLimitService,
} from './account-email-rate-limit.service.js';

@Module({
  imports: [
    ThrottlerModule.forRoot(createAuthRateLimitOptions()),
  ],
  providers: [
    {
      provide: SessionRefreshRateLimitService,
      inject: [getStorageToken()],
      useFactory: (
        storage: ThrottlerStorage,
      ): SessionRefreshRateLimitService =>
        new SessionRefreshRateLimitService(storage),
    },
    {
      provide: AccountEmailRateLimitService,
      inject: [getStorageToken()],
      useFactory: (
        storage: ThrottlerStorage,
      ): AccountEmailRateLimitService =>
        new AccountEmailRateLimitService(storage),
    },
  ],
  exports: [
    ThrottlerModule,
    SessionRefreshRateLimitService,
    AccountEmailRateLimitService,
  ],
})
export class AuthRateLimitModule {}

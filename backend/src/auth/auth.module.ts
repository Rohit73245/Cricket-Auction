import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../config/auth-config.module.js';

import {
  createJwtOptions,
} from './jwt/jwt.config.js';

import {
  AccessTokenService,
} from './jwt/access-token.service.js';

import {
  RefreshCookieService,
} from './cookies/refresh-cookie.service.js';

import {
  AuthOriginGuard,
} from './http/auth-origin.guard.js';

import { ThrottlerModule } from '@nestjs/throttler';

import {
  createAuthRateLimitOptions,
} from './rate-limit/auth-rate-limit.config.js';

import {
  AuthRateLimitGuard,
} from './rate-limit/auth-rate-limit.guard.js';

import {
  PasswordHashService,
} from './password/password-hash.service.js';

import {
  PasswordOperationQueueService,
} from './password/password-operation-queue.service.js';

@Module({
  imports: [
    ThrottlerModule.forRoot(createAuthRateLimitOptions()),
    AuthConfigModule,

    JwtModule.registerAsync({
      global: false,
      imports: [AuthConfigModule],
      inject: [AUTH_CONFIG],
      useFactory: createJwtOptions,
    }),
  ],
  providers: [
    PasswordOperationQueueService,
    PasswordHashService,
    AuthRateLimitGuard,
    AccessTokenService,
    RefreshCookieService,
    AuthOriginGuard,
  ],
  exports: [
    PasswordHashService,
    AuthRateLimitGuard,
    ThrottlerModule,
    AccessTokenService,
    RefreshCookieService,
    AuthOriginGuard,
  ],
})
export class AuthModule {}

import {
  AuthModule,
} from '../auth.module.js';

import {
  PasswordHashService,
} from '../password/password-hash.service.js';

import {
  PasswordResetIssuanceService,
} from './password-reset-issuance.service.js';

import {
  PasswordResetConsumptionService,
} from './password-reset-consumption.service.js';

import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  AuthRateLimitModule,
} from '../rate-limit/auth-rate-limit.module.js';

import {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import {
  OneTimeTokenService,
} from './one-time-token.service.js';

import {
  EmailVerificationIssuanceService,
} from './email-verification-issuance.service.js';

import {
  EmailVerificationConsumptionService,
} from './email-verification-consumption.service.js';

@Module({
  imports: [
    AuthModule,
    PrismaModule,
    AuthConfigModule,
    AuthRateLimitModule,
  ],
  providers: [
    {
      provide: PasswordResetIssuanceService,
      inject: [
        PrismaService,
        OneTimeTokenService,
        AUTH_CONFIG,
      ],
      useFactory: (
        prisma: PrismaService,
        tokens: OneTimeTokenService,
        config: AuthConfig,
      ) => new PasswordResetIssuanceService(
        prisma,
        tokens,
        config,
      ),
    },
    {
      provide: PasswordResetConsumptionService,
      inject: [
        PrismaService,
        OneTimeTokenService,
        PasswordHashService,
        AccountEmailRateLimitService,
      ],
      useFactory: (
        prisma: PrismaService,
        tokens: OneTimeTokenService,
        passwords: PasswordHashService,
        accountRateLimit: AccountEmailRateLimitService,
      ) => new PasswordResetConsumptionService(
        prisma,
        tokens,
        passwords,
        accountRateLimit,
      ),
    },

    OneTimeTokenService,
    {
      provide: EmailVerificationIssuanceService,
      inject: [
        PrismaService,
        OneTimeTokenService,
        AUTH_CONFIG,
      ],
      useFactory: (
        prisma: PrismaService,
        tokens: OneTimeTokenService,
        config: AuthConfig,
      ): EmailVerificationIssuanceService =>
        new EmailVerificationIssuanceService(
          prisma,
          tokens,
          config,
        ),
    },
    {
      provide: EmailVerificationConsumptionService,
      inject: [
        PrismaService,
        OneTimeTokenService,
        AccountEmailRateLimitService,
      ],
      useFactory: (
        prisma: PrismaService,
        tokens: OneTimeTokenService,
        accountRateLimit: AccountEmailRateLimitService,
      ): EmailVerificationConsumptionService =>
        new EmailVerificationConsumptionService(
          prisma,
          tokens,
          accountRateLimit,
        ),
    },
  ],
  exports: [
    PasswordResetIssuanceService,
    PasswordResetConsumptionService,
    OneTimeTokenService,
    EmailVerificationIssuanceService,
    EmailVerificationConsumptionService,
  ],
})
export class AuthTokenModule {}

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
    PrismaModule,
    AuthConfigModule,
    AuthRateLimitModule,
  ],
  providers: [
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
    OneTimeTokenService,
    EmailVerificationIssuanceService,
    EmailVerificationConsumptionService,
  ],
})
export class AuthTokenModule {}

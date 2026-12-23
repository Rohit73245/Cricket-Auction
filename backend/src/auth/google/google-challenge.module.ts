import {
  GoogleChallengeAcknowledgementService,
} from './google-challenge-acknowledgement.service.js';

import { Module } from '@nestjs/common';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  GoogleChallengeIssuanceService,
} from './google-challenge-issuance.service.js';

import {
  GoogleChallengeConsumptionService,
} from './google-challenge-consumption.service.js';

import {
  GoogleChallengePreflightService,
} from './google-challenge-preflight.service.js';

import {
  GoogleChallengeCookieService,
} from './google-challenge-cookie.service.js';

/**
 * Internal Google challenge infrastructure.
 *
 * Secret generation remains private to this module.
 * Consumers receive issuance, consumption, preflight and cookie services.
 *
 * This module does not expose HTTP endpoints, activate
 * authentication or schedule database cleanup.
 */
@Module({
  imports: [
    PrismaModule,
    AuthConfigModule,
  ],
  providers: [
    {
      provide: GoogleChallengeAcknowledgementService,
      inject: [PrismaService, GoogleChallengeSecretService],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ) => new GoogleChallengeAcknowledgementService(
        prisma,
        secrets,
      ),
    },
    GoogleChallengeSecretService,
    {
      provide: GoogleChallengeIssuanceService,
      inject: [
        PrismaService,
        GoogleChallengeSecretService,
      ],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ): GoogleChallengeIssuanceService =>
        new GoogleChallengeIssuanceService(
          prisma,
          secrets,
        ),
    },
    {
      provide: GoogleChallengeConsumptionService,
      inject: [
        PrismaService,
        GoogleChallengeSecretService,
      ],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ): GoogleChallengeConsumptionService =>
        new GoogleChallengeConsumptionService(
          prisma,
          secrets,
        ),
    },
    {
      provide: GoogleChallengePreflightService,
      inject: [
        PrismaService,
        GoogleChallengeSecretService,
      ],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ): GoogleChallengePreflightService =>
        new GoogleChallengePreflightService(
          prisma,
          secrets,
        ),
    },
    {
      provide: GoogleChallengeCookieService,
      inject: [AUTH_CONFIG],
      useFactory: (
        config: AuthConfig,
      ): GoogleChallengeCookieService =>
        new GoogleChallengeCookieService(config),
    },
  ],
  exports: [
    GoogleChallengeAcknowledgementService,
    GoogleChallengeIssuanceService,
    GoogleChallengeConsumptionService,
    GoogleChallengePreflightService,
    GoogleChallengeCookieService,
  ],
})
export class GoogleChallengeModule {}

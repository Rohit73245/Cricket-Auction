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
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  GoogleEnrollmentIssuanceService,
} from './google-enrollment-issuance.service.js';

import {
  GoogleEnrollmentCompletionService,
} from './google-enrollment-completion.service.js';

import {
  GoogleEnrollmentCookieService,
} from './google-enrollment-cookie.service.js';

/**
 * Internal Google enrollment infrastructure.
 *
 * Secret generation remains private to this module.
 * Issuance requires a previously verified Google identity
 * and a successfully consumed browser-bound challenge.
 *
 * This module does not expose HTTP endpoints, issue
 * sessions, activate authentication or schedule cleanup.
 */
@Module({
  imports: [
    PrismaModule,
    AuthConfigModule,
  ],
  providers: [
    GoogleEnrollmentSecretService,
    {
      provide: GoogleEnrollmentIssuanceService,
      inject: [
        PrismaService,
        GoogleEnrollmentSecretService,
      ],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleEnrollmentSecretService,
      ): GoogleEnrollmentIssuanceService =>
        new GoogleEnrollmentIssuanceService(
          prisma,
          secrets,
        ),
    },
    {
      provide: GoogleEnrollmentCompletionService,
      inject: [
        PrismaService,
        GoogleEnrollmentSecretService,
      ],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleEnrollmentSecretService,
      ): GoogleEnrollmentCompletionService =>
        new GoogleEnrollmentCompletionService(
          prisma,
          secrets,
        ),
    },
    {
      provide: GoogleEnrollmentCookieService,
      inject: [AUTH_CONFIG],
      useFactory: (
        config: AuthConfig,
      ): GoogleEnrollmentCookieService =>
        new GoogleEnrollmentCookieService(config),
    },
  ],
  exports: [
    GoogleEnrollmentIssuanceService,
    GoogleEnrollmentCompletionService,
    GoogleEnrollmentCookieService,
  ],
})
export class GoogleEnrollmentModule {}

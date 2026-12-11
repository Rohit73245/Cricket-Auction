import { Module } from '@nestjs/common';

import { OAuth2Client } from 'google-auth-library';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  GoogleCredentialVerificationService,
  type GoogleIdTokenVerifier,
} from './google-credential-verification.service.js';

export const GOOGLE_ID_TOKEN_VERIFIER = Symbol(
  'GOOGLE_ID_TOKEN_VERIFIER',
);

/**
 * Internal Google authentication infrastructure.
 *
 * This module does not expose HTTP endpoints, issue sessions,
 * consume nonces or activate Google authentication.
 */
@Module({
  imports: [AuthConfigModule],
  providers: [
    {
      provide: GOOGLE_ID_TOKEN_VERIFIER,
      useFactory: (): GoogleIdTokenVerifier =>
        new OAuth2Client(),
    },
    {
      provide: GoogleCredentialVerificationService,
      inject: [
        GOOGLE_ID_TOKEN_VERIFIER,
        AUTH_CONFIG,
      ],
      useFactory: (
        verifier: GoogleIdTokenVerifier,
        config: AuthConfig,
      ): GoogleCredentialVerificationService =>
        new GoogleCredentialVerificationService(
          verifier,
          config.google?.clientId ?? null,
        ),
    },
  ],
  exports: [GoogleCredentialVerificationService],
})
export class GoogleAuthModule {}

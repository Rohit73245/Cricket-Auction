import { CoordinatedSessionInspectionService } from '../session/coordinated-session-inspection.service.js';
import { CoordinatedHttpSessionInspectionController } from './coordinated-http-session-inspection.controller.js';
import { CoordinatedRevocationService } from '../session/coordinated-revocation.service.js';
import { CoordinatedHttpRevocationReconciliationController } from './coordinated-http-revocation-reconciliation.controller.js';
import { SessionLookupService } from '../session/session-lookup.service.js';
import { CoordinatedHttpLogoutController } from './coordinated-http-logout.controller.js';
import { CoordinatedHttpLogoutService } from './coordinated-http-logout.service.js';
import { CoordinatedDurableLogoutService } from '../session/coordinated-durable-logout.service.js';
import { AuthLogoutStatusService } from '../operation/auth-logout-status.service.js';
import { AuthenticatedSessionService } from './authenticated-session.service.js';
import { CoordinatedRestorationRecoveryWorkflowService } from '../workflow/coordinated-restoration-recovery-workflow.service.js';

import { CoordinatedHttpRestorationRecoveryController } from './coordinated-http-restoration-recovery.controller.js';

import { CoordinatedGoogleSuccessorVerificationService } from '../google/coordinated-google-successor-verification.service.js';
import { CoordinatedHttpGoogleSuccessorService } from './coordinated-http-google-successor.service.js';
import { CoordinatedHttpGoogleSuccessorController } from './coordinated-http-google-successor.controller.js';

import { AuthOperationStatusService } from '../operation/auth-operation-status.service.js';
import { CoordinatedHttpStatusService } from './coordinated-http-status.service.js';
import { CoordinatedHttpStatusController } from './coordinated-http-status.controller.js';

import { AuthLostResponseRecoveryService } from '../operation/auth-lost-response-recovery.service.js';
import { AuthSessionAcknowledgementService } from '../operation/auth-session-acknowledgement.service.js';
import { CoordinatedHttpRecoveryService } from './coordinated-http-recovery.service.js';
import { CoordinatedHttpRecoveryController } from './coordinated-http-recovery.controller.js';

import { CoordinatedRefreshService } from '../session/coordinated-refresh.service.js';
import { RefreshTokenService } from '../session/refresh-token.service.js';
import { SessionRefreshRateLimitService } from '../rate-limit/session-refresh-rate-limit.service.js';
import { CoordinatedRefreshWorkflowService } from '../workflow/coordinated-refresh-workflow.service.js';
import { CoordinatedHttpRefreshService } from './coordinated-http-refresh.service.js';
import { CoordinatedHttpRefreshController } from './coordinated-http-refresh.controller.js';

import { AUTH_CONFIG } from '../../config/auth-config.module.js';
import type { AuthConfig } from '../../config/auth.config.js';
import { GoogleAuthModule } from '../google/google-auth.module.js';
import { GoogleCredentialVerificationService } from '../google/google-credential-verification.service.js';
import { GoogleIdentityResolutionService } from '../google/google-identity-resolution.service.js';
import { GoogleChallengeSecretService } from '../google/google-challenge-secret.service.js';
import { GoogleEnrollmentSecretService } from '../google/google-enrollment-secret.service.js';
import { CoordinatedGoogleChallengeConsumptionService } from '../google/coordinated-google-challenge-consumption.service.js';
import { CoordinatedGoogleChallengePreflightService } from '../google/coordinated-google-challenge-preflight.service.js';
import { CoordinatedGoogleEnrollmentHandoffService } from '../google/coordinated-google-enrollment-handoff.service.js';
import { CoordinatedGoogleEnrollmentCompletionService } from '../google/coordinated-google-enrollment-completion.service.js';
import {
  CoordinatedGoogleAuthenticationWorkflowService,
  CoordinatedGoogleEnrollmentWorkflowService,
} from '../workflow/coordinated-google-authentication-workflow.service.js';
import { CoordinatedHttpGoogleAuthenticationService } from './coordinated-http-google-authentication.service.js';
import { CoordinatedHttpGoogleAuthenticationController } from './coordinated-http-google-authentication.controller.js';

import { GoogleChallengeModule } from '../google/google-challenge.module.js';
import { CoordinatedHttpGoogleChallengeController } from './coordinated-http-google-challenge.controller.js';
import { CoordinatedHttpGoogleChallengeService } from './coordinated-http-google-challenge.service.js';

import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';
import { AccountLoginRateLimitModule } from '../rate-limit/account-login-rate-limit.module.js';
import { AccountLookupService } from '../account/account-lookup.service.js';
import { PasswordHashService } from '../password/password-hash.service.js';
import { DummyPasswordVerificationService } from '../workflow/dummy-password-verification.service.js';
import { SessionCreationService } from '../session/session-creation.service.js';
import { AccessTokenService } from '../jwt/access-token.service.js';
import { AccountLoginReservationService } from '../rate-limit/account-login-reservation.service.js';
import { AccountLoginFailureService } from '../rate-limit/account-login-failure.service.js';
import { AccountLoginReleaseService } from '../rate-limit/account-login-release.service.js';
import { CoordinatedLoginWorkflowService } from '../workflow/coordinated-login-workflow.service.js';
import { CoordinatedHttpLoginService } from './coordinated-http-login.service.js';
import { CoordinatedHttpLoginController } from './coordinated-http-login.controller.js';

import { Module } from '@nestjs/common';

import { PrismaModule } from '../../prisma.module.js';

import { PrismaService } from '../../prisma.service.js';

import { AuthConfigModule } from '../../config/auth-config.module.js';

import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';

import { AuthRateLimitGuard } from '../rate-limit/auth-rate-limit.guard.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { BrowserContextPersistenceService } from '../browser-context/browser-context-persistence.service.js';

import { AuthOperationPersistenceService } from '../operation/auth-operation-persistence.service.js';

import { CoordinatedCredentialCookieService } from '../cookies/coordinated-credential-cookie.service.js';

import { AuthOriginGuard } from './auth-origin.guard.js';

import { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';

import { CoordinatedHttpContextService } from './coordinated-http-context.service.js';

import { CoordinatedHttpContextController } from './coordinated-http-context.controller.js';

@Module({
  imports: [
    GoogleAuthModule,
    GoogleChallengeModule,
    PrismaModule,
    AuthConfigModule,
    AuthRateLimitModule,
    AuthModule,
    AccountModule,
    SessionModule,
    AccountLoginRateLimitModule,
  ],

  controllers: [
    CoordinatedHttpSessionInspectionController,
    CoordinatedHttpRevocationReconciliationController,
    CoordinatedHttpLogoutController,
    CoordinatedHttpGoogleSuccessorController,
    CoordinatedHttpRecoveryController,
    CoordinatedHttpRestorationRecoveryController,
    CoordinatedHttpStatusController,
    CoordinatedHttpRefreshController,
    CoordinatedHttpGoogleAuthenticationController,
    CoordinatedHttpGoogleChallengeController,
    CoordinatedHttpContextController,
    CoordinatedHttpLoginController,
  ],

  providers: [
    {
      provide: CoordinatedSessionInspectionService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new CoordinatedSessionInspectionService(prisma),
    },
    {
      provide: CoordinatedRevocationService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new CoordinatedRevocationService(prisma),
    },
    {
      provide: AuthenticatedSessionService,
      inject: [AccessTokenService, SessionLookupService],
      useFactory: (
        accessTokens: AccessTokenService,
        sessions: SessionLookupService,
      ) => new AuthenticatedSessionService(accessTokens, sessions),
    },

    {
      provide: CoordinatedHttpLogoutService,
      inject: [
        AuthOperationPersistenceService,
        AuthLogoutStatusService,
        CoordinatedCredentialCookieService,
        CoordinatedHttpCredentialService,
        AuthenticatedSessionService,
        CoordinatedDurableLogoutService,
      ],
      useFactory: (
        operations: AuthOperationPersistenceService,
        outcomes: AuthLogoutStatusService,
        cookies: CoordinatedCredentialCookieService,
        proofs: CoordinatedHttpCredentialService,
        authentication: AuthenticatedSessionService,
        revocations: CoordinatedDurableLogoutService,
      ) =>
        new CoordinatedHttpLogoutService(
          operations,
          outcomes,
          cookies,
          proofs,
          authentication,
          revocations,
        ),
    },

    {
      provide: CoordinatedDurableLogoutService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new CoordinatedDurableLogoutService(prisma),
    },

    {
      provide: AuthLogoutStatusService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new AuthLogoutStatusService(prisma),
    },

    {
      provide: CoordinatedRestorationRecoveryWorkflowService,
      inject: [AuthSessionAcknowledgementService, AccessTokenService],
      useFactory: (
        acknowledgement: AuthSessionAcknowledgementService,
        accessTokens: AccessTokenService,
      ) =>
        new CoordinatedRestorationRecoveryWorkflowService(
          acknowledgement,
          accessTokens,
        ),
    },
    {
      provide: CoordinatedGoogleSuccessorVerificationService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new CoordinatedGoogleSuccessorVerificationService(prisma),
    },
    {
      provide: CoordinatedHttpGoogleSuccessorService,
      inject: [
        CoordinatedGoogleSuccessorVerificationService,
        CoordinatedHttpCredentialService,
      ],
      useFactory: (
        verification: CoordinatedGoogleSuccessorVerificationService,
        proofs: CoordinatedHttpCredentialService,
      ) => new CoordinatedHttpGoogleSuccessorService(verification, proofs),
    },
    {
      provide: AuthOperationStatusService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new AuthOperationStatusService(prisma),
    },
    {
      provide: CoordinatedHttpStatusService,
      inject: [AuthOperationStatusService, CoordinatedHttpCredentialService],
      useFactory: (
        operations: AuthOperationStatusService,
        proofs: CoordinatedHttpCredentialService,
      ) => new CoordinatedHttpStatusService(operations, proofs),
    },

    {
      provide: AuthLostResponseRecoveryService,
      inject: [PrismaService, RefreshTokenService],
      useFactory: (prisma: PrismaService, tokens: RefreshTokenService) =>
        new AuthLostResponseRecoveryService(prisma, tokens),
    },
    {
      provide: AuthSessionAcknowledgementService,
      inject: [PrismaService, RefreshTokenService],
      useFactory: (prisma: PrismaService, tokens: RefreshTokenService) =>
        new AuthSessionAcknowledgementService(prisma, tokens),
    },
    {
      provide: CoordinatedHttpRecoveryService,
      inject: [
        AuthLostResponseRecoveryService,
        AuthSessionAcknowledgementService,
        CoordinatedHttpCredentialService,
        CoordinatedCredentialCookieService,
      ],
      useFactory: (
        recovery: AuthLostResponseRecoveryService,
        acknowledgement: AuthSessionAcknowledgementService,
        proofs: CoordinatedHttpCredentialService,
        cookies: CoordinatedCredentialCookieService,
      ) =>
        new CoordinatedHttpRecoveryService(
          recovery,
          acknowledgement,
          proofs,
          cookies,
        ),
    },
    {
      provide: CoordinatedRefreshService,
      inject: [
        PrismaService,
        RefreshTokenService,
        SessionRefreshRateLimitService,
      ],
      useFactory: (
        prisma: PrismaService,
        tokens: RefreshTokenService,
        limiter: SessionRefreshRateLimitService,
      ) => new CoordinatedRefreshService(prisma, tokens, limiter),
    },
    {
      provide: CoordinatedRefreshWorkflowService,
      inject: [CoordinatedRefreshService, AccessTokenService],
      useFactory: (
        rotations: CoordinatedRefreshService,
        accessTokens: AccessTokenService,
      ) => new CoordinatedRefreshWorkflowService(rotations, accessTokens),
    },
    {
      provide: CoordinatedHttpRefreshService,
      inject: [
        CoordinatedRefreshWorkflowService,
        CoordinatedHttpCredentialService,
        CoordinatedCredentialCookieService,
      ],
      useFactory: (
        workflow: CoordinatedRefreshWorkflowService,
        proofs: CoordinatedHttpCredentialService,
        cookies: CoordinatedCredentialCookieService,
      ) => new CoordinatedHttpRefreshService(workflow, proofs, cookies),
    },
    GoogleChallengeSecretService,
    GoogleEnrollmentSecretService,
    {
      provide: CoordinatedGoogleChallengeConsumptionService,
      inject: [PrismaService, GoogleChallengeSecretService],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ) => new CoordinatedGoogleChallengeConsumptionService(prisma, secrets),
    },
    {
      provide: CoordinatedGoogleChallengePreflightService,
      inject: [PrismaService, GoogleChallengeSecretService],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleChallengeSecretService,
      ) => new CoordinatedGoogleChallengePreflightService(prisma, secrets),
    },
    {
      provide: CoordinatedGoogleEnrollmentHandoffService,
      inject: [PrismaService, GoogleEnrollmentSecretService],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleEnrollmentSecretService,
      ) => new CoordinatedGoogleEnrollmentHandoffService(prisma, secrets),
    },
    {
      provide: CoordinatedGoogleEnrollmentCompletionService,
      inject: [PrismaService, GoogleEnrollmentSecretService],
      useFactory: (
        prisma: PrismaService,
        secrets: GoogleEnrollmentSecretService,
      ) => new CoordinatedGoogleEnrollmentCompletionService(prisma, secrets),
    },
    {
      provide: CoordinatedGoogleAuthenticationWorkflowService,
      inject: [
        AUTH_CONFIG,
        GoogleCredentialVerificationService,
        CoordinatedGoogleChallengeConsumptionService,
        CoordinatedGoogleChallengePreflightService,
        GoogleIdentityResolutionService,
        CoordinatedGoogleEnrollmentHandoffService,
        SessionCreationService,
        AccessTokenService,
      ],
      useFactory: (
        config: AuthConfig,
        credentials: GoogleCredentialVerificationService,
        consumption: CoordinatedGoogleChallengeConsumptionService,
        preflight: CoordinatedGoogleChallengePreflightService,
        identities: GoogleIdentityResolutionService,
        handoffs: CoordinatedGoogleEnrollmentHandoffService,
        sessions: SessionCreationService,
        accessTokens: AccessTokenService,
      ) =>
        new CoordinatedGoogleAuthenticationWorkflowService(
          config,
          credentials,
          consumption,
          preflight,
          identities,
          handoffs,
          sessions,
          accessTokens,
        ),
    },
    {
      provide: CoordinatedGoogleEnrollmentWorkflowService,
      inject: [
        AUTH_CONFIG,
        CoordinatedGoogleEnrollmentCompletionService,
        SessionCreationService,
        AccessTokenService,
      ],
      useFactory: (
        config: AuthConfig,
        completion: CoordinatedGoogleEnrollmentCompletionService,
        sessions: SessionCreationService,
        accessTokens: AccessTokenService,
      ) =>
        new CoordinatedGoogleEnrollmentWorkflowService(
          config,
          completion,
          sessions,
          accessTokens,
        ),
    },
    CoordinatedHttpGoogleAuthenticationService,
    {
      provide: GoogleIdentityResolutionService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new GoogleIdentityResolutionService(prisma),
    },
    CoordinatedHttpGoogleChallengeService,
    {
      provide: DummyPasswordVerificationService,
      inject: [PasswordHashService],
      useFactory: (passwords: PasswordHashService) =>
        new DummyPasswordVerificationService(passwords),
    },
    {
      provide: CoordinatedLoginWorkflowService,
      inject: [
        AccountLookupService,
        PasswordHashService,
        DummyPasswordVerificationService,
        SessionCreationService,
        AccessTokenService,
        AccountLoginReservationService,
        AccountLoginFailureService,
        AccountLoginReleaseService,
      ],
      useFactory: (
        accounts: AccountLookupService,
        passwords: PasswordHashService,
        dummyPasswords: DummyPasswordVerificationService,
        sessions: SessionCreationService,
        accessTokens: AccessTokenService,
        reservations: AccountLoginReservationService,
        failures: AccountLoginFailureService,
        releases: AccountLoginReleaseService,
      ) =>
        new CoordinatedLoginWorkflowService(
          accounts,
          passwords,
          dummyPasswords,
          sessions,
          accessTokens,
          reservations,
          failures,
          releases,
        ),
    },
    CoordinatedHttpLoginService,
    AuthOriginGuard,
    AuthRateLimitGuard,
    BrowserContextCredentialService,
    CoordinatedCredentialCookieService,

    {
      provide: BrowserContextPersistenceService,

      inject: [PrismaService, BrowserContextCredentialService],

      useFactory: (
        prisma: PrismaService,
        credentials: BrowserContextCredentialService,
      ) => new BrowserContextPersistenceService(prisma, credentials),
    },

    {
      provide: AuthOperationPersistenceService,

      inject: [PrismaService, BrowserContextCredentialService],

      useFactory: (
        prisma: PrismaService,
        credentials: BrowserContextCredentialService,
      ) => new AuthOperationPersistenceService(prisma, credentials),
    },

    {
      provide: CoordinatedHttpCredentialService,

      inject: [CoordinatedCredentialCookieService],

      useFactory: (cookies: CoordinatedCredentialCookieService) =>
        new CoordinatedHttpCredentialService(cookies),
    },

    {
      provide: CoordinatedHttpContextService,

      inject: [
        BrowserContextPersistenceService,
        AuthOperationPersistenceService,
        CoordinatedCredentialCookieService,
        CoordinatedHttpCredentialService,
      ],

      useFactory: (
        contexts: BrowserContextPersistenceService,
        operations: AuthOperationPersistenceService,
        cookies: CoordinatedCredentialCookieService,
        proofs: CoordinatedHttpCredentialService,
      ) =>
        new CoordinatedHttpContextService(
          contexts,
          operations,
          cookies,
          proofs,
        ),
    },
  ],
})
export class CoordinatedHttpModule {}

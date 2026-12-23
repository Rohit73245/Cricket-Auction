import { AuthEmailRequestQueueService } from './auth-email-request-queue.service.js';
import { AuthConfigModule } from '../../config/auth-config.module.js';
import { PrismaModule } from '../../prisma.module.js';
import { PrismaService } from '../../prisma.service.js';
import { GoogleAuthModule } from '../google/google-auth.module.js';
import { GoogleChallengeModule } from '../google/google-challenge.module.js';
import { GoogleEnrollmentModule } from '../google/google-enrollment.module.js';
import { GoogleIdentityResolutionService } from '../google/google-identity-resolution.service.js';
import { GoogleAuthenticationWorkflowService } from './google-authentication-workflow.service.js';
import { GoogleEnrollmentWorkflowService } from './google-enrollment-workflow.service.js';

import { ForgotPasswordWorkflowService } from './forgot-password-workflow.service.js';

import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';
import { ResendVerificationWorkflowService } from './resend-verification-workflow.service.js';

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';

import { AccountLoginRateLimitModule } from '../rate-limit/account-login-rate-limit.module.js';

import { RegistrationWorkflowService } from './registration-workflow.service.js';

import { DummyPasswordVerificationService } from './dummy-password-verification.service.js';

import { LoginWorkflowService } from './login-workflow.service.js';

import { RefreshWorkflowService } from './refresh-workflow.service.js';

import { AuthEmailModule } from '../email/auth-email.module.js';

@Module({
  imports: [
    AuthModule,
    AccountModule,
    SessionModule,
    AccountLoginRateLimitModule,
    AuthEmailModule,
    AuthRateLimitModule,
    AuthConfigModule,
    PrismaModule,
    GoogleAuthModule,
    GoogleChallengeModule,
    GoogleEnrollmentModule,
  ],
  providers: [
    {
      provide: GoogleIdentityResolutionService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new GoogleIdentityResolutionService(prisma),
    },
    GoogleAuthenticationWorkflowService,
    GoogleEnrollmentWorkflowService,
    RegistrationWorkflowService,
    DummyPasswordVerificationService,
    LoginWorkflowService,
    RefreshWorkflowService,
    ResendVerificationWorkflowService,
    ForgotPasswordWorkflowService,
    AuthEmailRequestQueueService,
  ],
  exports: [
    GoogleAuthenticationWorkflowService,
    GoogleEnrollmentWorkflowService,
    RegistrationWorkflowService,
    LoginWorkflowService,
    RefreshWorkflowService,
    ResendVerificationWorkflowService,
    ForgotPasswordWorkflowService,
    AuthEmailRequestQueueService,
  ],
})
export class AuthWorkflowModule {}

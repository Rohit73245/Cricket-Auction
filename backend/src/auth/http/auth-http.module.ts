import { Module } from '@nestjs/common';

import {
  AuthTokenModule,
} from '../token/auth-token.module.js';

import {
  AuthEmailController,
} from './auth-email.controller.js';
import { AuthConfigModule } from '../../config/auth-config.module.js';

import { AuthModule } from '../auth.module.js';

import {
  AuthWorkflowModule,
} from '../workflow/auth-workflow.module.js';

import {
  SessionModule,
} from '../session/session.module.js';

import { AuthController } from './auth.controller.js';

import {
  AuthRefreshController,
} from './auth-refresh.controller.js';

import {
  AuthLogoutController,
} from './auth-logout.controller.js';

import {
  AuthSessionRecoveryController,
} from './auth-session-recovery.controller.js';

import {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import { AccountModule } from '../account/account.module.js';

import {
  AuthAccountController,
} from './auth-account.controller.js';

import {
  AuthPasswordRecoveryController,
} from './auth-password-recovery.controller.js';

import {
  GoogleChallengeModule,
} from '../google/google-challenge.module.js';

import {
  GoogleEnrollmentModule,
} from '../google/google-enrollment.module.js';

import {
  AuthGoogleChallengeController,
} from './auth-google-challenge.controller.js';

import {
  AuthGoogleController,
} from './auth-google.controller.js';

import {
  AuthGoogleEnrollmentController,
} from './auth-google-enrollment.controller.js';

import {
  AuthUsernameAvailabilityController,
} from './auth-username-availability.controller.js';

@Module({
  imports: [
    AuthConfigModule,
    AuthModule,
    AuthWorkflowModule,
    SessionModule,
    AccountModule,
    AuthTokenModule,
    GoogleChallengeModule,
    GoogleEnrollmentModule,
  ],
  controllers: [
    AuthController,
    AuthRefreshController,
    AuthLogoutController,
    AuthSessionRecoveryController,
    AuthAccountController,
    AuthEmailController,
    AuthPasswordRecoveryController,
    AuthGoogleChallengeController,
    AuthGoogleController,
    AuthGoogleEnrollmentController,
    AuthUsernameAvailabilityController,
  ],
  providers: [AuthenticatedSessionService],
  exports: [AuthenticatedSessionService],
})
export class AuthHttpModule {}

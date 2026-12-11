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

// Deliberately not imported by the production AppModule.
// Production activation requires separate verification.
import {
  AuthRefreshController,
} from './auth-refresh.controller.js';

import {
  AuthLogoutController,
} from './auth-logout.controller.js';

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

@Module({
  imports: [
    AuthConfigModule,
    AuthModule,
    AuthWorkflowModule,
    SessionModule,
    AccountModule,
    AuthTokenModule,
  ],
  controllers: [
    AuthController,
    AuthRefreshController,
    AuthLogoutController,
    AuthAccountController,
    AuthEmailController,
    AuthPasswordRecoveryController,
  ],
  providers: [AuthenticatedSessionService],
  exports: [AuthenticatedSessionService],
})
export class AuthHttpModule {}

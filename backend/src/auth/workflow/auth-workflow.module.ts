import {
  ForgotPasswordWorkflowService,
} from './forgot-password-workflow.service.js';

import { AuthRateLimitModule } from '../rate-limit/auth-rate-limit.module.js';
import { ResendVerificationWorkflowService } from './resend-verification-workflow.service.js';

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';

import {
  AccountLoginRateLimitModule,
} from '../rate-limit/account-login-rate-limit.module.js';

import {
  RegistrationWorkflowService,
} from './registration-workflow.service.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

import {
  LoginWorkflowService,
} from './login-workflow.service.js';

import {
  RefreshWorkflowService,
} from './refresh-workflow.service.js';

import {
  AuthEmailModule,
} from '../email/auth-email.module.js';

@Module({
  imports: [
    AuthModule,
    AccountModule,
    SessionModule,
    AccountLoginRateLimitModule,
    AuthEmailModule,
    AuthRateLimitModule,
  ],
  providers: [
    RegistrationWorkflowService,
    DummyPasswordVerificationService,
    LoginWorkflowService,
    RefreshWorkflowService,
    ResendVerificationWorkflowService,
    ForgotPasswordWorkflowService,
  ],
  exports: [
    RegistrationWorkflowService,
    LoginWorkflowService,
    RefreshWorkflowService,
    ResendVerificationWorkflowService,
    ForgotPasswordWorkflowService,
  ],
})
export class AuthWorkflowModule {}

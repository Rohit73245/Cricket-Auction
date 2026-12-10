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

@Module({
  imports: [
    AuthModule,
    AccountModule,
    SessionModule,
    AccountLoginRateLimitModule,
  ],
  providers: [
    RegistrationWorkflowService,
    DummyPasswordVerificationService,
    LoginWorkflowService,
    RefreshWorkflowService,
  ],
  exports: [
    RegistrationWorkflowService,
    LoginWorkflowService,
    RefreshWorkflowService,
  ],
})
export class AuthWorkflowModule {}

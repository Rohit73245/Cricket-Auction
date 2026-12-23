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

import { RefreshWorkflowService } from './refresh-workflow.service.js';

import 'reflect-metadata';
import { AuthEmailModule } from '../email/auth-email.module.js';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';
import { AccountLoginRateLimitModule } from '../rate-limit/account-login-rate-limit.module.js';
import { AuthWorkflowModule } from './auth-workflow.module.js';
import { RegistrationWorkflowService } from './registration-workflow.service.js';

import { DummyPasswordVerificationService } from './dummy-password-verification.service.js';

import { LoginWorkflowService } from './login-workflow.service.js';

describe('AuthWorkflowModule foundation', () => {
  it('imports the existing authentication infrastructure', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthWorkflowModule,
    );

    expect(imports).toContain(AuthModule);
  });

  it('imports the existing account module', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthWorkflowModule,
    );

    expect(imports).toContain(AccountModule);
  });

  it('imports the existing session module', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthWorkflowModule,
    );

    expect(imports).toContain(SessionModule);
  });

  it('imports exactly the eleven approved modules', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthWorkflowModule,
    );

    expect(imports).toHaveLength(11);
    expect(imports).toEqual(
      expect.arrayContaining([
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
      ]),
    );
  });

  it('does not expose public controllers', () => {
    const controllers =
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AuthWorkflowModule) ??
      [];

    expect(controllers).toEqual([]);
  });

  it('registers exactly the approved workflow providers', () => {
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AuthWorkflowModule) ?? [];

    expect(providers).toEqual([
      {
        provide: GoogleIdentityResolutionService,
        inject: [PrismaService],
        useFactory: expect.any(Function),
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
    ]);
  });

  it('exports exactly the approved workflow providers', () => {
    const exports =
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, AuthWorkflowModule) ?? [];

    expect(exports).toEqual([
      GoogleAuthenticationWorkflowService,
      GoogleEnrollmentWorkflowService,
      RegistrationWorkflowService,
      LoginWorkflowService,
      RefreshWorkflowService,
      ResendVerificationWorkflowService,
      ForgotPasswordWorkflowService,
      AuthEmailRequestQueueService,
    ]);
  });

  it('does not introduce a direct reverse module dependency', () => {
    for (const existingModule of [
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
    ]) {
      const imports =
        Reflect.getMetadata(MODULE_METADATA.IMPORTS, existingModule) ?? [];

      expect(imports).not.toContain(AuthWorkflowModule);
    }
  });

  it('keeps Google identity resolution private', () => {
    const exported = Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      AuthWorkflowModule,
    );

    expect(exported).not.toContain(GoogleIdentityResolutionService);
  });

  it('does not register duplicate workflow providers', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AuthWorkflowModule,
    );

    const tokens = providers.map(
      (provider: any) => provider.provide ?? provider,
    );

    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

import {
  RefreshWorkflowService,
} from './refresh-workflow.service.js';

import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { AuthModule } from '../auth.module.js';
import { AccountModule } from '../account/account.module.js';
import { SessionModule } from '../session/session.module.js';
import {
  AccountLoginRateLimitModule,
} from '../rate-limit/account-login-rate-limit.module.js';
import { AuthWorkflowModule } from './auth-workflow.module.js';
import {
  RegistrationWorkflowService,
} from './registration-workflow.service.js';

import {
  DummyPasswordVerificationService,
} from './dummy-password-verification.service.js';

import {
  LoginWorkflowService,
} from './login-workflow.service.js';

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

  it('imports exactly the four approved modules', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthWorkflowModule,
    );

    expect(imports).toEqual([
      AuthModule,
      AccountModule,
      SessionModule,
      AccountLoginRateLimitModule,
    ]);
  });

  it('does not expose public controllers', () => {
    const controllers = Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      AuthWorkflowModule,
    ) ?? [];

    expect(controllers).toEqual([]);
  });

  it('registers exactly the approved workflow providers', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AuthWorkflowModule,
    ) ?? [];

    expect(providers).toEqual([
      RegistrationWorkflowService,
      DummyPasswordVerificationService,
      LoginWorkflowService,
      RefreshWorkflowService,
    ]);
  });

  it('exports exactly the approved workflow providers', () => {
    const exports = Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      AuthWorkflowModule,
    ) ?? [];

    expect(exports).toEqual([
      RegistrationWorkflowService,
      LoginWorkflowService,
      RefreshWorkflowService,
    ]);
  });

  it('does not introduce a direct reverse module dependency', () => {
    for (const existingModule of [
      AuthModule,
      AccountModule,
      SessionModule,
      AccountLoginRateLimitModule,
    ]) {
      const imports = Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        existingModule,
      ) ?? [];

      expect(imports).not.toContain(AuthWorkflowModule);
    }
  });
});

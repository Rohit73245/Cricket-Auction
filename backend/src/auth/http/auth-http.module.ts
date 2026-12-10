import { Module } from '@nestjs/common';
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
@Module({
  imports: [
    AuthConfigModule,
    AuthModule,
    AuthWorkflowModule,
    SessionModule,
  ],
  controllers: [AuthController],
})
export class AuthHttpModule {}

import {
  PasswordResetDeliveryService,
} from './password-reset-delivery.service.js';

import { Module } from '@nestjs/common';

import {
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import {
  AuthEmailTransportService,
} from './auth-email-transport.service.js';

import {
  AuthEmailTemplateService,
} from './auth-email-template.service.js';

import {
  AuthTokenModule,
} from '../token/auth-token.module.js';

import {
  EmailVerificationDeliveryService,
} from './email-verification-delivery.service.js';

@Module({
  imports: [
    AuthConfigModule,
    AuthTokenModule,
  ],
  providers: [
    PasswordResetDeliveryService,
    AuthEmailTransportService,
    AuthEmailTemplateService,
    EmailVerificationDeliveryService,
  ],
  exports: [
    PasswordResetDeliveryService,
    AuthEmailTransportService,
    AuthEmailTemplateService,
    EmailVerificationDeliveryService,
  ],
})
export class AuthEmailModule {}

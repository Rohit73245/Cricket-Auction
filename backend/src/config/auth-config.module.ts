import { Module } from '@nestjs/common';
import {
  parseAuthConfig,
  type AuthConfig,
} from './auth.config.js';

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

@Module({
  providers: [
    {
      provide: AUTH_CONFIG,
      useFactory: (): AuthConfig =>
        parseAuthConfig(process.env),
    },
  ],
  exports: [AUTH_CONFIG],
})
export class AuthConfigModule {}

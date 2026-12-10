import { Module } from '@nestjs/common';

import {
  AuthRateLimitModule,
} from '../rate-limit/auth-rate-limit.module.js';

import {
  SessionRefreshRateLimitService,
} from '../rate-limit/session-refresh-rate-limit.service.js';

import {
  PrismaModule,
} from '../../prisma.module.js';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../../config/auth-config.module.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SessionCreationService,
} from './session-creation.service.js';

import {
  SessionRotationService,
} from './session-rotation.service.js';

import {
  SessionLookupService,
} from './session-lookup.service.js';

import {
  SessionRevocationService,
} from './session-revocation.service.js';

import {
  SessionCookieOwnershipService,
} from './session-cookie-ownership.service.js';

@Module({
  imports: [
    AuthRateLimitModule,
    PrismaModule,
    AuthConfigModule,
  ],
  providers: [
    {
      provide: SessionCookieOwnershipService,
      inject: [PrismaService, RefreshTokenService],
      useFactory: (
        prisma: PrismaService,
        refreshTokens: RefreshTokenService,
      ): SessionCookieOwnershipService =>
        new SessionCookieOwnershipService(
          prisma,
          refreshTokens,
        ),
    },
    RefreshTokenService,
    {
      provide: SessionLookupService,
      inject: [PrismaService],
      useFactory: (
        prisma: PrismaService,
      ): SessionLookupService =>
        new SessionLookupService(prisma),
    },
    {
      provide: SessionRevocationService,
      inject: [PrismaService],
      useFactory: (
        prisma: PrismaService,
      ): SessionRevocationService =>
        new SessionRevocationService(prisma),
    },
    {
      provide: SessionRotationService,
      inject: [
        PrismaService,
        RefreshTokenService,
        SessionRefreshRateLimitService,
      ],
      useFactory: (
        prisma: PrismaService,
        refreshTokens: RefreshTokenService,
        refreshLimiter: SessionRefreshRateLimitService,
      ): SessionRotationService =>
        new SessionRotationService(
          prisma,
          refreshTokens,
          refreshLimiter,
        ),
    },
    {
      provide: SessionCreationService,
      inject: [
        PrismaService,
        RefreshTokenService,
        AUTH_CONFIG,
      ],
      useFactory: (
        prisma: PrismaService,
        refreshTokens: RefreshTokenService,
        config: AuthConfig,
      ): SessionCreationService =>
        new SessionCreationService(
          prisma,
          refreshTokens,
          config,
        ),
    },
  ],
  exports: [
    SessionCookieOwnershipService,
    RefreshTokenService,
    SessionLookupService,
    SessionRevocationService,
    SessionCreationService,
    SessionRotationService,
  ],
})
export class SessionModule {}

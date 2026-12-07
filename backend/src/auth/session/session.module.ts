import { Module } from '@nestjs/common';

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

@Module({
  imports: [
    PrismaModule,
    AuthConfigModule,
  ],
  providers: [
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
      ],
      useFactory: (
        prisma: PrismaService,
        refreshTokens: RefreshTokenService,
      ): SessionRotationService =>
        new SessionRotationService(
          prisma,
          refreshTokens,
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
    RefreshTokenService,
    SessionLookupService,
    SessionRevocationService,
    SessionCreationService,
    SessionRotationService,
  ],
})
export class SessionModule {}

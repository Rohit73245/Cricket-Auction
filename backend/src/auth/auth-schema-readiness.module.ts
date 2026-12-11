import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma.module.js';

import {
  AuthSchemaReadinessService,
} from './auth-schema-readiness.service.js';

import {
  AuthSchemaReadinessLifecycle,
} from './auth-schema-readiness.lifecycle.js';

/**
 * Internal authentication schema initialization gate.
 *
 * Reuses the shared Prisma provider and exposes no
 * HTTP controllers or public module providers.
 *
 * Production activation is performed separately.
 */
@Module({
  imports: [PrismaModule],
  providers: [
    AuthSchemaReadinessService,
    AuthSchemaReadinessLifecycle,
  ],
})
export class AuthSchemaReadinessModule {}

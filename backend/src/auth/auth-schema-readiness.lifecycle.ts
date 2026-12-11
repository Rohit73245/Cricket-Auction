import {
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';

import {
  AuthSchemaReadinessService,
} from './auth-schema-readiness.service.js';

/**
 * Authentication schema readiness initialization gate.
 *
 * The shared Prisma module must initialize before this
 * module's lifecycle hook executes.
 *
 * A rejected readiness check prevents successful
 * application initialization.
 */
@Injectable()
export class AuthSchemaReadinessLifecycle
  implements OnModuleInit
{
  constructor(
    private readonly readiness: AuthSchemaReadinessService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.readiness.assertReady();
  }
}

import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

const DATABASE_CONNECTION_TIMEOUT_MS = 5000;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor() {
    const connectionString = process.env['DATABASE_URL'];

    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }

    // Connection-string options can override adapter options.
    // Normalize the URL before constructing the PostgreSQL adapter.
    // Preserve unrelated startup options and enforce UTC last.
    let databaseUrl: URL;

    try {
      databaseUrl = new URL(connectionString);
    } catch {
      throw new Error('DATABASE_URL is invalid');
    }

    const configuredOptions =
      databaseUrl.searchParams.getAll('options');

    if (configuredOptions.length > 1) {
      throw new Error('DATABASE_URL contains ambiguous options');
    }

    const existingOptions = configuredOptions[0]?.trim() ?? '';

    const utcOptions = existingOptions
      ? existingOptions + ' -c timezone=UTC'
      : '-c timezone=UTC';

    databaseUrl.searchParams.set('options', utcOptions);

    const adapter = new PrismaPg({
      connectionString: databaseUrl.toString(),
      // Store and interpret database-generated timestamps in UTC.
      options: utcOptions,
      connectionTimeoutMillis:
        DATABASE_CONNECTION_TIMEOUT_MS,
    });
    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();

    // Verify actual database readiness before startup.
    await this.$queryRaw`SELECT 1`;
  }

  async onApplicationShutdown(): Promise<void> {
    // Disconnect only after module destruction and
    // application resource disposal have completed.
    await this.$disconnect();
  }
}

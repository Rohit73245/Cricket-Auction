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

    const adapter = new PrismaPg({
      connectionString,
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

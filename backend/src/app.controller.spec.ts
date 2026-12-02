import { Test, TestingModule } from '@nestjs/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma.service.js';

describe('AppController', () => {
  let appController: AppController;

  const prisma = {
    $queryRaw: vi.fn(),
  };

  beforeEach(async () => {
    prisma.$queryRaw.mockReset();
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('should return Hello World!', () => {
    expect(appController.getHello()).toBe('Hello World!');
  });

  it('should return successful health status', async () => {
    const result = await appController.getHealth();

    expect(result).toMatchObject({
      status: 'ok',
      service: 'cricket-auction-api',
      database: 'connected',
    });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(new Date(result.timestamp).toISOString())
      .toBe(result.timestamp);
  });

  it('should reject when the database is unavailable', async () => {
    prisma.$queryRaw.mockRejectedValue(
      new Error('Database unavailable')
    );

    await expect(appController.getHealth())
      .rejects.toThrow('Database unavailable');
  });
});

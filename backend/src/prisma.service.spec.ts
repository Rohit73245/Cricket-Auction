import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const mocks = vi.hoisted(() => ({
  adapter: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock('@prisma/adapter-pg', () => ({
  PrismaPg: class {
    constructor(options: unknown) {
      mocks.adapter(options);
    }
  },
}));

vi.mock('../generated/prisma/client.js', () => ({
  PrismaClient: class {
    $connect = mocks.connect;
    $queryRaw = mocks.query;
    $disconnect = mocks.disconnect;
  },
}));

import { PrismaService } from './prisma.service.js';

const baseUrl =
  'postgresql://test_user:test_password@127.0.0.1:1/test_db';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function construct(url: string) {
  vi.stubEnv('DATABASE_URL', url);
  return new PrismaService();
}

function adapterOptions() {
  return mocks.adapter.mock.calls[0]![0] as {
    connectionString: string;
    options: string;
    connectionTimeoutMillis: number;
  };
}

describe('PrismaService UTC startup configuration', () => {
  it('enforces UTC without existing startup options', () => {
    construct(baseUrl);

    const options = adapterOptions();

    expect(options.options).toBe('-c timezone=UTC');
    expect(
      new URL(options.connectionString)
        .searchParams.get('options'),
    ).toBe('-c timezone=UTC');

    expect(options.connectionTimeoutMillis).toBe(5000);
  });

  it('preserves unrelated startup options', () => {
    const url = new URL(baseUrl);

    url.searchParams.set(
      'options',
      '-c statement_timeout=3000',
    );
    url.searchParams.set('sslmode', 'require');

    construct(url.toString());

    const options = adapterOptions();

    expect(options.options).toBe(
      '-c statement_timeout=3000 -c timezone=UTC',
    );

    expect(
      new URL(options.connectionString)
        .searchParams.get('sslmode'),
    ).toBe('require');
  });

  it('places UTC after an existing timezone override', () => {
    const url = new URL(baseUrl);

    url.searchParams.set(
      'options',
      '-c timezone=Asia/Kolkata',
    );

    construct(url.toString());

    const options = adapterOptions();

    expect(options.options).toBe(
      '-c timezone=Asia/Kolkata -c timezone=UTC',
    );

    expect(
      new URL(options.connectionString)
        .searchParams.get('options'),
    ).toBe(options.options);
  });

  it('normalizes empty startup options', () => {
    construct(baseUrl + '?options=%20%20');

    expect(adapterOptions().options)
      .toBe('-c timezone=UTC');
  });

  it('rejects duplicate startup options', () => {
    expect(() => construct(
      baseUrl + '?options=one&options=two',
    )).toThrow('DATABASE_URL contains ambiguous options');

    expect(mocks.adapter).not.toHaveBeenCalled();
  });

  it('rejects missing database configuration', () => {
    expect(() => construct(''))
      .toThrow('DATABASE_URL is not configured');

    expect(mocks.adapter).not.toHaveBeenCalled();
  });

  it('sanitizes invalid database configuration', () => {
    expect(() => construct('invalid-fixture-secret'))
      .toThrow(/^DATABASE_URL is invalid$/);

    expect(mocks.adapter).not.toHaveBeenCalled();
  });

  it('connects before probing database readiness', async () => {
    const service = construct(baseUrl);

    await service.onModuleInit();

    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledTimes(1);

    expect(mocks.connect.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.query.mock.invocationCallOrder[0]!,
      );

    expect(
      mocks.query.mock.calls[0]![0].join('').trim(),
    ).toBe('SELECT 1');
  });

  it('does not probe after connection failure', async () => {
    const service = construct(baseUrl);

    mocks.connect.mockRejectedValueOnce(
      new Error('Fixture connection failure'),
    );

    await expect(service.onModuleInit()).rejects.toThrow();

    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('disconnects during application shutdown', async () => {
    const service = construct(baseUrl);

    await service.onApplicationShutdown();

    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
  });
});

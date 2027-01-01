import 'reflect-metadata';

import {
  Module,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import type { INestApplication } from '@nestjs/common';

import { NestFactory } from '@nestjs/core';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaService } from '../prisma.service.js';

import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';

import {
  OfficialRetentionDraftController,
} from './official-retention-draft.controller.js';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  initialize: vi.fn(),
}));

vi.mock('./official-retention-draft-api.service.js', () => ({
  createAuthorizedOfficialRetentionDraft: mocks.create,
  readAuthorizedOfficialRetentionDraft: mocks.read,
  saveAuthorizedOfficialRetentionConfiguration: mocks.save,
}));

vi.mock('./official-retention-persistent-initialization.js', () => ({
  initializePersistentOfficialRetentionDraft: mocks.initialize,
}));

const id = '12345678-1234-4234-8234-123456789abc';
const prisma = {};
const actor = { identity: { userId: 'server-user' }, session: {} };

const body = {
  name: 'Official Retention',
  leagueId: 'IPL',
  season: '2025',
};

const configuration = {
  selectedTeamCodes: ['A', 'B'],
  excludedPlayerIds: [],
  queueMode: 'ALL_PLAYERS',
};

const authenticate = vi.fn(async (request: {
  headers: { authorization?: string };
}) => {
  if (request.headers.authorization !== 'Bearer test-session') {
    throw new UnauthorizedException();
  }

  return actor;
});

@Module({
  controllers: [OfficialRetentionDraftController],
  providers: [
    { provide: PrismaService, useValue: prisma },
    {
      provide: AuthenticatedSessionService,
      useValue: { requireActiveSession: authenticate },
    },
  ],
})
class TestModule {}

describe('Official Retention authenticated HTTP transport', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, {
      logger: false,
      abortOnError: false,
    });

    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/auctions/official-retention`;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.create.mockReset().mockResolvedValue({ auctionId: id });
    mocks.read.mockReset().mockResolvedValue({ auctionId: id });
    mocks.save.mockReset().mockResolvedValue(configuration);
    mocks.initialize.mockReset().mockResolvedValue({});
  });

  async function request(
    method: string,
    path: string,
    data?: unknown,
    authenticated = true,
  ) {
    const headers: Record<string, string> = {};

    if (authenticated) {
      headers.authorization = 'Bearer test-session';
    }

    if (data !== undefined) {
      headers['content-type'] = 'application/json';
    }

    return fetch(`${base}${path}`, {
      method,
      headers,
      ...(data === undefined ? {} : {
        body: JSON.stringify(data),
      }),
    });
  }

  function noPersistence() {
    for (const mock of Object.values(mocks)) {
      expect(mock).not.toHaveBeenCalled();
    }
  }

  it('creates through authenticated verified snapshot binding', async () => {
    const response = await request('POST', '/drafts', body);
    expect(response.status).toBe(201);

    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      prisma, actor, body,
    );
  });

  it('reads only through the authorized draft service', async () => {
    const response = await request('GET', `/drafts/${id}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(
      prisma, actor, id,
    );
  });

  it('saves only the official configuration fields', async () => {
    const response = await request(
      'PUT', `/drafts/${id}/configuration`, configuration,
    );

    expect(response.status).toBe(200);

    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      prisma, actor, id, configuration,
    );
  });

  it('initializes without accepting client retention decisions', async () => {
    const response = await request(
      'POST', `/drafts/${id}/initialize`, {},
    );

    expect(response.status).toBe(200);

    expect(mocks.initialize).toHaveBeenCalledExactlyOnceWith(
      prisma, actor, id,
    );
  });

  it.each([
    ['POST', '/drafts'],
    ['GET', `/drafts/${id}`],
    ['PUT', `/drafts/${id}/configuration`],
    ['POST', `/drafts/${id}/initialize`],
  ])('rejects unauthenticated %s %s', async (method, path) => {
    const response = await request(method, path, undefined, false);

    expect(response.status).toBe(401);
    noPersistence();
  });

  it('rejects caller supplied snapshot IDs', async () => {
    const response = await request(
      'POST', '/drafts', { ...body, datasetId: id },
    );

    expect(response.status).toBe(400);
    noPersistence();
  });

  it('rejects caller supplied retained-player information', async () => {
    const response = await request(
      'POST', `/drafts/${id}/initialize`, { retainedPlayers: [] },
    );

    expect(response.status).toBe(400);
    noPersistence();
  });

  it('rejects invalid auction IDs', async () => {
    const response = await request('GET', '/drafts/invalid');

    expect(response.status).toBe(400);
    noPersistence();
  });

  it('preserves transactional authorization denials', async () => {
    mocks.read.mockRejectedValueOnce(new ForbiddenException());

    const response = await request('GET', `/drafts/${id}`);

    expect(response.status).toBe(403);
  });
});

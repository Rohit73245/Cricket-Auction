import {
  ConflictException,
  ForbiddenException,
  Module,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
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
  ExistingLeagueRetentionDraftController,
} from './existing-league-retention-draft.controller.js';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  invite: vi.fn(),
  revoke: vi.fn(),
  accept: vi.fn(),
  list: vi.fn(),
  readiness: vi.fn(),
  readDecision: vi.fn(),
  decide: vi.fn(),
  initialize: vi.fn(),
}));

vi.mock('./existing-league-retention-draft-state.js', () => ({
  createAuthorizedExistingLeagueRetentionDraft: mocks.create,
  readAuthorizedExistingLeagueRetentionDraft: mocks.read,
  saveAuthorizedExistingLeagueRetentionConfiguration: mocks.save,
  createExistingLeagueRetentionInvitation: mocks.invite,
  revokeExistingLeagueRetentionInvitation: mocks.revoke,
  acceptExistingLeagueRetentionInvitation: mocks.accept,
  listExistingLeagueRetentionInvitations: mocks.list,
  readExistingLeagueRetentionReadiness: mocks.readiness,
  readExistingLeagueRetentionTeamDecision: mocks.readDecision,
  finalizeExistingLeagueRetentionTeamDecision: mocks.decide,
  initializeStoredExistingLeagueRetentionDraft: mocks.initialize,
}));

const authentication = {
  requireActiveSession: vi.fn(),
};

const prisma = {};

const actor = {
  identity: {
    userId: '00000000-0000-4000-8000-000000000001',
  },
};

const id = '00000000-0000-4000-8000-000000000002';

const draft = {
  name: 'Existing League Auction',
  leagueId: 'IPL',
  season: '2027',
};

const configuration = {
  expectedRevision: 0,
  configuration: {
    selectedTeamCodes: ['A', 'B'],
    excludedPlayerIds: [],
    queueMode: 'ALL_PLAYERS',
  },
};

const createPath = '/auctions/existing-league-custom-retention';
const readPath = `/auctions/${id}/existing-league-custom-retention/setup`;
const savePath =
  `/auctions/${id}/existing-league-custom-retention/configuration`;

@Module({
  controllers: [ExistingLeagueRetentionDraftController],
  providers: [
    { provide: PrismaService, useValue: prisma },
    {
      provide: AuthenticatedSessionService,
      useValue: authentication,
    },
  ],
})
class TestModule {}

describe('Existing League retention authenticated HTTP API', () => {
  let app: INestApplication;
  let url: string;

  async function http(method: string, path: string, body?: unknown) {
    return fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : {
        body: JSON.stringify(body),
      }),
    });
  }

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    authentication.requireActiveSession.mockResolvedValue(actor);
    mocks.create.mockResolvedValue({ auctionId: id });
    mocks.read.mockResolvedValue({ auctionId: id, revision: 0 });
    mocks.save.mockResolvedValue({ auctionId: id, revision: 1 });
    mocks.invite.mockResolvedValue({ auctionId: id });
    mocks.revoke.mockResolvedValue({ auctionId: id });
    mocks.accept.mockResolvedValue({ auctionId: id });
    mocks.list.mockResolvedValue({ auctionId: id });
    mocks.readiness.mockResolvedValue({ auctionId: id });
    mocks.readDecision.mockResolvedValue({ auctionId: id });
    mocks.decide.mockResolvedValue({ auctionId: id });
    mocks.initialize.mockResolvedValue({ auctionId: id });
  });

  it('creates an authenticated draft', async () => {
    const response = await http('POST', createPath, draft);
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ auctionId: id });
    expect(mocks.create).toHaveBeenCalledWith(prisma, actor, draft);
  });

  it('reads authenticated draft configuration', async () => {
    const response = await http('GET', readPath);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.read).toHaveBeenCalledWith(prisma, actor, id);
  });

  it('saves revision-bound draft configuration', async () => {
    const response = await http('PUT', savePath, configuration);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.save).toHaveBeenCalledWith(
      prisma, actor, id, configuration,
    );
  });

  it.each([
    ['POST', createPath, draft],
    ['GET', readPath, undefined],
    ['PUT', savePath, configuration],
  ] as const)('rejects unauthenticated %s %s', async (method, path, body) => {
    authentication.requireActiveSession.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    expect((await http(method, path, body)).status).toBe(401);

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('rejects an invalid read auction ID', async () => {
    const response = await http('GET', readPath.replace(id, 'invalid'));
    expect(response.status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('rejects an invalid configuration auction ID', async () => {
    const response = await http(
      'PUT', savePath.replace(id, 'invalid'), configuration,
    );

    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('rejects injected draft host identity', async () => {
    const response = await http('POST', createPath, {
      ...draft,
      hostUserId: id,
    });

    expect(response.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects injected configuration ownership', async () => {
    const response = await http('PUT', savePath, {
      ...configuration,
      ownerUserId: id,
    });

    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('preserves stale revision conflict responses', async () => {
    mocks.save.mockRejectedValueOnce(new ConflictException());

    expect(
      (await http('PUT', savePath, configuration)).status,
    ).toBe(409);
  });

  it('preserves nonhost authorization rejection', async () => {
    mocks.read.mockRejectedValueOnce(new ForbiddenException());
    expect((await http('GET', readPath)).status).toBe(403);
  });

  it('preserves invalid auction state rejection', async () => {
    mocks.save.mockRejectedValueOnce(new ConflictException());

    expect(
      (await http('PUT', savePath, configuration)).status,
    ).toBe(409);
  });



  const prefix = `/auctions/${id}/existing-league-custom-retention`;

  const invitationId = '00000000-0000-4000-8000-000000000003';

  const invitationBody = {
    teamCode: 'A',
    recipientId: id,
    draftRevision: 1,
    draftDigest: 'a'.repeat(64),
  };

  const decisionBody = {
    draftRevision: 1,
    draftDigest: 'a'.repeat(64),
    teamCode: 'A',
    selections: [],
  };

  const cases = [
    {
      name: 'invite',
      method: 'POST',
      path: `${prefix}/invitations`,
      body: invitationBody,
      args: [invitationBody],
      status: 201,
    },
    {
      name: 'list',
      method: 'GET',
      path: `${prefix}/invitations`,
      body: undefined,
      args: [],
      status: 200,
    },
    {
      name: 'revoke',
      method: 'POST',
      path: `${prefix}/invitations/${invitationId}/revoke`,
      body: {},
      args: [invitationId],
      status: 200,
    },
    {
      name: 'accept',
      method: 'POST',
      path: `${prefix}/invitations/${invitationId}/accept`,
      body: {},
      args: [invitationId],
      status: 200,
    },
    {
      name: 'readiness',
      method: 'GET',
      path: `${prefix}/retention-configuration`,
      body: undefined,
      args: [],
      status: 200,
    },
    {
      name: 'readDecision',
      method: 'GET',
      path: `${prefix}/retention-decisions/A`,
      body: undefined,
      args: ['A'],
      status: 200,
    },
    {
      name: 'decide',
      method: 'POST',
      path: `${prefix}/retention-decisions`,
      body: decisionBody,
      args: [decisionBody],
      status: 201,
    },
    {
      name: 'initialize',
      method: 'POST',
      path: `${prefix}/finalize`,
      body: {},
      args: [],
      status: 200,
    },
  ] as const;

  it.each(cases)(
    'authenticates and delegates $name',
    async item => {
      const response = await http(item.method, item.path, item.body);

      expect(response.status).toBe(item.status);
      expect(response.headers.get('cache-control')).toBe('no-store');

      expect(mocks[item.name]).toHaveBeenCalledWith(
        prisma, actor, id, ...item.args,
      );
    },
  );

  it.each(cases)(
    'rejects unauthenticated $name',
    async item => {
      authentication.requireActiveSession.mockRejectedValueOnce(
        new UnauthorizedException(),
      );

      const response = await http(item.method, item.path, item.body);

      expect(response.status).toBe(401);
      expect(mocks[item.name]).not.toHaveBeenCalled();
    },
  );

  it('rejects additional ownership claims during invitation creation', async () => {
    const response = await http('POST', `${prefix}/invitations`, {
      ...invitationBody,
      ownerUserId: id,
    });

    expect(response.status).toBe(400);
    expect(mocks.invite).not.toHaveBeenCalled();
  });

  it('rejects injected owner information in retention decisions', async () => {
    const response = await http(
      'POST', `${prefix}/retention-decisions`, {
        ...decisionBody,
        ownerUserId: id,
      },
    );

    expect(response.status).toBe(400);
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it('rejects client-supplied finalization decisions', async () => {
    const response = await http('POST', `${prefix}/finalize`, {
      teams: [],
    });

    expect(response.status).toBe(400);
    expect(mocks.initialize).not.toHaveBeenCalled();
  });

  it('rejects malformed invitation identifiers', async () => {
    const response = await http(
      'POST', `${prefix}/invitations/invalid/accept`, {},
    );

    expect(response.status).toBe(400);
    expect(mocks.accept).not.toHaveBeenCalled();
  });

});

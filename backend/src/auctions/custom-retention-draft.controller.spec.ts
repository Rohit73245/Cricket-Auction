import 'reflect-metadata';

import {
  ConflictException,
  ForbiddenException,
  Module,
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

import {
  AuthenticatedSessionService,
} from '../auth/http/authenticated-session.service.js';

import { PrismaService } from '../prisma.service.js';

import {
  CustomRetentionDraftController,
} from './custom-retention-draft.controller.js';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  invite: vi.fn(),
  revoke: vi.fn(),
  accept: vi.fn(),
  saveDecisionConfig: vi.fn(),
  readDecisionConfig: vi.fn(),
  readTeamDecision: vi.fn(),
  submitDecision: vi.fn(),
  readInitialized: vi.fn(),
  finalizeQueue: vi.fn(),
  materialize: vi.fn(),
  storedSource: Object.freeze({ loadFinalized: vi.fn() }),
}));

vi.mock(
  './fully-customised-retention-persistence.js',
  () => ({
    createAuthorizedCustomRetentionDraft: mocks.create,
    loadAuthorizedCustomRetentionDraft: mocks.read,
    saveAuthorizedCustomRetentionDraft: mocks.save,
    createCustomRetentionOwnerInvitation: mocks.invite,
    revokeCustomRetentionOwnerInvitation: mocks.revoke,
    acceptCustomRetentionOwnerInvitation: mocks.accept,
    saveAuthorizedCustomRetentionDecisionConfig: mocks.saveDecisionConfig,
    readAuthorizedCustomRetentionDecisionConfig: mocks.readDecisionConfig,
    readAuthorizedCustomRetentionTeamDecision: mocks.readTeamDecision,
    readAuthorizedInitializedCustomRetentionState: mocks.readInitialized,
    finalizeAuthorizedCustomRetentionTeamDecision: mocks.submitDecision,
    initializePersistentFullyCustomisedRetentionDraft: mocks.materialize,
    storedCustomRetentionSelectionSource: mocks.storedSource,
  }),
);

vi.mock(
  './retention-queue-finalization.service.js',
  () => ({
    finalizeAuthorizedCustomRetentionQueue: mocks.finalizeQueue,
  }),
);

const id = '12345678-1234-4234-8234-123456789abc';

const authenticationEvidence = Object.freeze({
  identity: {
    userId: 'authenticated-user',
    sessionId: 'authenticated-session',
  },
  session: {},
});

const prisma = Object.freeze({});

const authenticate = vi.fn(async (request: {
  headers: { authorization?: string };
}) => {
  if (request.headers.authorization !== 'Bearer test-session') {
    throw new UnauthorizedException();
  }

  return authenticationEvidence;
});

const configuration = {
  teams: [
    { teamCode: 'A', teamName: 'Team A' },
    { teamCode: 'B', teamName: 'Team B' },
  ],
  currency: 'INR',
  teamPurse: '100000.00',
  previousPlayers: [
    {
      playerId: 'P1',
      name: 'Synthetic Player A',
      role: 'BATTER',
      previousTeam: 'Team A',
      previousPrice: '1000.00',
      basePrice: '73.25',
    },
    {
      playerId: 'P2',
      name: 'Synthetic Player B',
      role: 'BOWLER',
      previousTeam: 'B',
      previousPrice: '900.00',
      basePrice: '35.00',
    },
  ],
};

const createBody = {
  name: 'Synthetic retention',
  visibility: 'PRIVATE',
  configuration,
};

const saveBody = {
  expectedRevision: 1,
  configuration,
};

const invitationId = '23456789-1234-4234-8234-123456789abc';
const recipientId = '34567890-1234-4234-8234-123456789abc';

const invitation = {
  teamCode: 'A',
  recipientId,
  draftRevision: 1,
  draftDigest: 'a'.repeat(64),
};

const invitationResult = {
  id: invitationId,
  auctionId: id,
  ...invitation,
};

const hostSettingsBody = {
  draftRevision: 1,
  draftDigest: 'a'.repeat(64),
  settings: {
    minimumSquadSize: 2,
    maximumSquadSize: 5,
    maximumRetentionSlots: 2,
    minimumRetentionPrice: '100.00',
    rtmEnabled: true,
    queueMode: 'ALL_PLAYERS',
    removedTeamCodes: [],
    bidIncrements: {
      mode: 'FIXED',
      increment: '50.00',
    },
  },
};

const ownerSelectionBody = {
  draftRevision: 1,
  draftDigest: 'a'.repeat(64),
  teamCode: 'A',
  selections: [{
    playerKey: 'b'.repeat(64),
    retentionPrice: '500.00',
  }],
};

const draftResult = {
  auctionId: id,
  revision: 1,
  contentDigest: 'a'.repeat(64),
};

@Module({
  controllers: [CustomRetentionDraftController],
  providers: [
    {
      provide: PrismaService,
      useValue: prisma,
    },
    {
      provide: AuthenticatedSessionService,
      useValue: {
        requireActiveSession: authenticate,
      },
    },
  ],
})
class TestModule {}

describe('Authenticated Custom Retention draft HTTP routes', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, {
      logger: false,
      abortOnError: false,
    });

    await app.listen(0, '127.0.0.1');

    base = `${await app.getUrl()}/auctions/custom-retention`;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockReset().mockResolvedValue(draftResult);
    mocks.read.mockReset().mockResolvedValue(draftResult);
    mocks.invite.mockReset().mockResolvedValue(invitationResult);
    mocks.revoke.mockReset().mockResolvedValue({ revoked: true });
    mocks.accept.mockReset().mockResolvedValue({ accepted: true });
    mocks.saveDecisionConfig.mockReset().mockResolvedValue(hostSettingsBody);
    mocks.readDecisionConfig.mockReset().mockResolvedValue(hostSettingsBody);
    mocks.readTeamDecision.mockReset().mockResolvedValue(ownerSelectionBody);
    mocks.submitDecision.mockReset().mockResolvedValue({ finalized: true });
    mocks.readInitialized.mockReset().mockResolvedValue({
      auctionId: id,
      initialized: true,
    });
    mocks.finalizeQueue.mockReset().mockResolvedValue({
      auctionId: id,
      queueFinalizedAt: '2027-01-01T12:00:00.000Z',
    });
    mocks.materialize.mockReset().mockResolvedValue({});
    mocks.save.mockReset().mockResolvedValue({
      ...draftResult,
      revision: 2,
    });
  });

  async function request(
    method: string,
    path: string,
    body?: unknown,
    authenticated = true,
  ) {
    const headers: Record<string, string> = {};

    if (authenticated) {
      headers.authorization = 'Bearer test-session';
    }

    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    return fetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body) }),
    });
  }

  function expectNoPersistence() {
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.invite).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(mocks.saveDecisionConfig).not.toHaveBeenCalled();
    expect(mocks.readDecisionConfig).not.toHaveBeenCalled();
    expect(mocks.readTeamDecision).not.toHaveBeenCalled();
    expect(mocks.submitDecision).not.toHaveBeenCalled();
    expect(mocks.readInitialized).not.toHaveBeenCalled();
    expect(mocks.finalizeQueue).not.toHaveBeenCalled();
    expect(mocks.materialize).not.toHaveBeenCalled();
  }

  it('creates a draft using server-authenticated evidence', async () => {
    const response = await request('POST', '/drafts', createBody);

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(draftResult);

    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      prisma,
      authenticationEvidence,
      createBody.name,
      createBody.visibility,
      configuration,
    );
  });

  it('reads only through the authorized persistence service', async () => {
    const response = await request('GET', `/drafts/${id}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(
      prisma,
      authenticationEvidence,
      id,
    );
  });

  it('passes the expected revision to transactional draft saving', async () => {
    const response = await request(
      'PUT',
      `/drafts/${id.toUpperCase()}`,
      saveBody,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 2 });

    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      prisma,
      authenticationEvidence,
      id,
      1,
      configuration,
    );
  });

  it.each(['POST', 'GET', 'PUT'])(
    'rejects an unauthenticated %s before persistence',
    async method => {
      const response = await request(
        method,
        method === 'POST' ? '/drafts' : `/drafts/${id}`,
        method === 'POST'
          ? createBody
          : method === 'PUT' ? saveBody : undefined,
        false,
      );

      expect(response.status).toBe(401);
      expectNoPersistence();
    },
  );

  it('rejects request-supplied authentication evidence', async () => {
    const response = await request('POST', '/drafts', {
      ...createBody,
      authenticated: authenticationEvidence,
    });

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects request-supplied auction identity on save', async () => {
    const response = await request('PUT', `/drafts/${id}`, {
      ...saveBody,
      auctionId: 'another-auction',
    });

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects injected team-owner identities', async () => {
    const response = await request('POST', '/drafts', {
      ...createBody,
      configuration: {
        ...configuration,
        teams: [{
          ...configuration.teams[0],
          ownerUserId: 'forged-owner',
        }, configuration.teams[1]],
      },
    });

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it.each(['GET', 'PUT'])(
    'rejects invalid auction IDs for %s',
    async method => {
      const response = await request(
        method,
        '/drafts/invalid-id',
        method === 'PUT' ? saveBody : undefined,
      );

      expect(response.status).toBe(400);
      expectNoPersistence();
    },
  );

  it('rejects invalid draft configuration before persistence', async () => {
    const response = await request('POST', '/drafts', {
      ...createBody,
      configuration: {
        ...configuration,
        teamPurse: '-1.00',
      },
    });

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('preserves transactional authorization denial', async () => {
    mocks.read.mockRejectedValueOnce(new ForbiddenException());

    const response = await request('GET', `/drafts/${id}`);

    expect(response.status).toBe(403);
  });

  it('preserves transactional revision conflict', async () => {
    mocks.save.mockRejectedValueOnce(new ConflictException());

    const response = await request(
      'PUT', `/drafts/${id}`, saveBody,
    );

    expect(response.status).toBe(409);
  });

  it('creates invitations through the authoritative service', async () => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations`,
      invitation,
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(invitationResult);

    expect(mocks.invite).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, invitation,
    );
  });

  it('revokes invitations through the authorized service', async () => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations/${invitationId}/revoke`,
      {},
    );

    expect(response.status).toBe(200);

    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, invitationId,
    );
  });

  it('accepts invitations using only authenticated identity', async () => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations/${invitationId}/accept`,
    );

    expect(response.status).toBe(200);

    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, invitationId,
    );
  });

  it.each(['create', 'revoke', 'accept'])(
    'rejects unauthenticated invitation %s',
    async action => {
      const path = action === 'create'
        ? `/drafts/${id}/invitations`
        : `/drafts/${id}/invitations/${invitationId}/${action}`;

      const response = await request(
        'POST',
        path,
        action === 'create' ? invitation : undefined,
        false,
      );

      expect(response.status).toBe(401);
      expectNoPersistence();
    },
  );

  it('rejects invalid auction identity during invitation creation', async () => {
    const response = await request(
      'POST',
      '/drafts/invalid-id/invitations',
      invitation,
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects invalid invitation identity during acceptance', async () => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations/invalid-id/accept`,
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it.each([
    'ownerUserId',
    'authenticated',
    'auctionId',
    'invitationId',
    'expiresAt',
  ])('rejects injected invitation field %s', async key => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations`,
      { ...invitation, [key]: 'forged-value' },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it.each([
    { teamCode: '' },
    { recipientId: 'invalid-user' },
    { draftRevision: 0 },
    { draftRevision: 1.5 },
    { draftDigest: 'invalid-digest' },
  ])('rejects invalid invitation binding %j', async patch => {
    const response = await request(
      'POST',
      `/drafts/${id}/invitations`,
      { ...invitation, ...patch },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it.each(['accept', 'revoke'])(
    'rejects owner injection during invitation %s',
    async action => {
      const response = await request(
        'POST',
        `/drafts/${id}/invitations/${invitationId}/${action}`,
        { ownerUserId: 'forged-owner' },
      );

      expect(response.status).toBe(400);
      expectNoPersistence();
    },
  );

  it('preserves invitation host authorization denial', async () => {
    mocks.invite.mockRejectedValueOnce(new ForbiddenException());

    const response = await request(
      'POST',
      `/drafts/${id}/invitations`,
      invitation,
    );

    expect(response.status).toBe(403);
  });

  it('preserves recipient acceptance conflicts', async () => {
    mocks.accept.mockRejectedValueOnce(new ConflictException());

    const response = await request(
      'POST',
      `/drafts/${id}/invitations/${invitationId}/accept`,
    );

    expect(response.status).toBe(409);
  });

  it('finalizes only through the stored authoritative source', async () => {
    const response = await request(
      'POST', `/drafts/${id}/finalize`, {},
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      auctionId: id, initialized: true,
    });

    expect(mocks.materialize).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, mocks.storedSource,
    );
  });

  it('submits host retention configuration through authorization', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-configuration`, hostSettingsBody,
    );

    expect(response.status).toBe(201);

    expect(mocks.saveDecisionConfig).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, hostSettingsBody,
    );
  });

  it('reads host configuration through authorization', async () => {
    const response = await request(
      'GET', `/drafts/${id}/retention-configuration`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    expect(mocks.readDecisionConfig).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id,
    );
  });

  it('reads only the requested authorized team context', async () => {
    const response = await request(
      'GET', `/drafts/${id}/retention-decisions/A`,
    );

    expect(response.status).toBe(200);

    expect(mocks.readTeamDecision).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, 'A',
    );
  });

  it('submits owner selections through authenticated identity', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-decisions`, ownerSelectionBody,
    );

    expect(response.status).toBe(201);

    expect(mocks.submitDecision).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id, ownerSelectionBody,
    );
  });

  it.each([
    ['POST', 'retention-configuration'],
    ['GET', 'retention-configuration'],
    ['GET', 'retention-decisions/A'],
    ['POST', 'retention-decisions'],
    ['POST', 'finalize'],
  ])('rejects unauthenticated %s %s', async (method, path) => {
    const response = await request(
      method, `/drafts/${id}/${path}`, undefined, false,
    );

    expect(response.status).toBe(401);
    expectNoPersistence();
  });

  it('rejects host identity injection', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-configuration`,
      { ...hostSettingsBody, hostUserId: 'forged' },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects configuration-level ownership injection', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-configuration`, {
        ...hostSettingsBody,
        settings: { ...hostSettingsBody.settings, ownerUserId: 'forged' },
      },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects owner identity injection', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-decisions`,
      { ...ownerSelectionBody, ownerUserId: 'forged' },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects forged player-team assignment fields', async () => {
    const response = await request(
      'POST', `/drafts/${id}/retention-decisions`, {
        ...ownerSelectionBody,
        selections: [{
          ...ownerSelectionBody.selections[0],
          teamCode: 'B',
        }],
      },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('rejects request supplied finalization decisions', async () => {
    const response = await request(
      'POST', `/drafts/${id}/finalize`,
      { teams: [], ownerUserId: 'forged' },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('preserves owner read authorization failure', async () => {
    mocks.readTeamDecision.mockRejectedValueOnce(new ForbiddenException());

    const response = await request(
      'GET', `/drafts/${id}/retention-decisions/B`,
    );

    expect(response.status).toBe(403);
  });

  it('preserves incomplete finalization conflict', async () => {
    mocks.materialize.mockRejectedValueOnce(new ConflictException());

    const response = await request('POST', `/drafts/${id}/finalize`, {});

    expect(response.status).toBe(409);
  });

  it('rejects new retention-configuration save missing mandatory live rules', async () => {
    const response = await request(
      'POST',
      `/drafts/${id}/retention-configuration`,
      {
        draftRevision: 1,
        draftDigest: 'a'.repeat(64),
        settings: {
          maximumSquadSize: 5,
          maximumRetentionSlots: 2,
          minimumRetentionPrice: '100.00',
          rtmEnabled: true,
          queueMode: 'ALL_PLAYERS',
          removedTeamCodes: [],
        },
      },
    );

    expect(response.status).toBe(400);
    expectNoPersistence();
  });

  it('recovers finalized state read-only through authorized service', async () => {
    const response = await request('GET', `/drafts/${id}/initialized`);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.readInitialized).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id,
    );
  });

  it('finalizes queue through authorized queue finalization service', async () => {
    const response = await request('POST', `/drafts/${id}/finalize-queue`, {});

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.finalizeQueue).toHaveBeenCalledExactlyOnceWith(
      prisma, authenticationEvidence, id,
    );
  });
});

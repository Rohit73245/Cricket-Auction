import 'reflect-metadata';

import {
  ForbiddenException,
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';

import { Test } from '@nestjs/testing';

import request from 'supertest';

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

import { FreshSquadController } from './fresh-squad.controller.js';

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  readSetup: vi.fn(),
  create: vi.fn(),
  configure: vi.fn(),
  initialize: vi.fn(),
  finalize: vi.fn(),
}));

vi.mock('./fresh-squad-secure-draft.js', () => ({
  createAuthorizedFreshSquadDraft: mocks.create,
}));

vi.mock('./fresh-squad-configuration-prisma.js', () => ({
  saveAuthorizedFreshSquadConfiguration: mocks.configure,
}));

vi.mock('./fresh-squad-persistent-initialization.js', () => ({
  initializePersistentFreshSquadDraft: mocks.initialize,
}));

vi.mock('./fresh-squad-finalization-prisma.js', () => ({
  finalizeAuthorizedFreshSquadQueue: mocks.finalize,
}));

vi.mock('./fresh-squad-setup-read.js', () => ({
  readAuthorizedFreshSquadSetup: mocks.readSetup,
}));

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const AUTH = Object.freeze({
  identity: Object.freeze({
    userId: 'trusted-server-user',
    sessionId: 'trusted-server-session',
  }),
  session: Object.freeze({
    userId: 'trusted-server-user',
    sessionId: 'trusted-server-session',
  }),
});

const PRISMA = Object.freeze({
  $transaction: vi.fn(() => {
    throw new Error('Database access prohibited in HTTP tests.');
  }),
});

const DRAFT = {
  name: 'Synthetic Fresh Squad',
  leagueId: 'IPL',
  season: 'SYNTHETIC',
};

const CONFIG = {
  selectedTeamCodes: ['TEST', 'TEST2'],
  excludedPlayerIds: [],
  queueMode: 'ALL_PLAYERS',
};

const RESULT = {
  status: 'DRAFT',
  phase: 'IDLE',
};

const operations = [
  {
    name: 'create',
    method: 'post' as const,
    path: '/auctions/fresh-squad',
    body: DRAFT,
    service: mocks.create,
    status: 201,
  },
  {
    name: 'configure',
    method: 'put' as const,
    path: `/auctions/${ID}/configuration`,
    body: CONFIG,
    service: mocks.configure,
    status: 200,
  },
  {
    name: 'initialize',
    method: 'post' as const,
    path: `/auctions/${ID}/initialize`,
    body: {},
    service: mocks.initialize,
    status: 201,
  },
  {
    name: 'finalize',
    method: 'post' as const,
    path: `/auctions/${ID}/finalize-queue`,
    body: {},
    service: mocks.finalize,
    status: 201,
  },
];

describe('Fresh Squad isolated HTTP boundary', () => {
  let app: INestApplication;

  function assertNoMutation(): void {
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(PRISMA.$transaction).not.toHaveBeenCalled();
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FreshSquadController],
      providers: [
        {
          provide: PrismaService,
          useValue: PRISMA,
        },
        {
          provide: AuthenticatedSessionService,
          useValue: {
            requireActiveSession: mocks.authenticate,
          },
        },
      ],
    }).compile();

    app = module.createNestApplication({
      logger: false,
    });

    app.setGlobalPrefix('api/v1');

    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }));

    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  beforeEach(() => {
    vi.resetAllMocks();

    mocks.authenticate.mockResolvedValue(AUTH);

    for (const operation of operations) {
      operation.service.mockResolvedValue(RESULT);
    }

    PRISMA.$transaction.mockImplementation(() => {
      throw new Error('Database access prohibited.');
    });
  });

  it('rejects unauthenticated setup reads', async () => {
    mocks.authenticate.mockRejectedValue(
      new UnauthorizedException('Invalid credentials.'),
    );

    await request(app.getHttpServer())
      .get(`/api/v1/auctions/${ID}/fresh-squad/setup`)
      .expect(401);

    expect(mocks.readSetup).not.toHaveBeenCalled();
    assertNoMutation();
  });

  it('delegates authenticated setup reads', async () => {
    mocks.readSetup.mockResolvedValue(RESULT);

    const response = await request(app.getHttpServer())
      .get(`/api/v1/auctions/${ID}/fresh-squad/setup`)
      .set('Authorization', 'Bearer synthetic.token.value')
      .expect(200);

    expect(response.body).toEqual(RESULT);
    expect(response.headers['cache-control']).toBe('no-store');

    expect(mocks.readSetup).toHaveBeenCalledTimes(1);
    expect(mocks.readSetup).toHaveBeenCalledWith(
      PRISMA,
      AUTH,
      ID,
    );

    assertNoMutation();
  });

  it('rejects malformed setup auction IDs', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/auctions/invalid/fresh-squad/setup')
      .set('Authorization', 'Bearer synthetic.token.value')
      .expect(400);

    expect(mocks.readSetup).not.toHaveBeenCalled();
    assertNoMutation();
  });

  it('propagates setup authorization denial', async () => {
    mocks.readSetup.mockRejectedValue(
      new ForbiddenException('Setup unavailable.'),
    );

    await request(app.getHttpServer())
      .get(`/api/v1/auctions/${ID}/fresh-squad/setup`)
      .set('Authorization', 'Bearer synthetic.token.value')
      .expect(403);

    expect(mocks.readSetup).toHaveBeenCalledTimes(1);
    assertNoMutation();
  });

  it.each(operations)(
    'rejects unauthenticated $name before mutation',
    async operation => {
      mocks.authenticate.mockRejectedValue(
        new UnauthorizedException('Invalid credentials.'),
      );

      await request(app.getHttpServer())
        [operation.method](`/api/v1${operation.path}`)
        .send(operation.body)
        .expect(401);

      expect(mocks.authenticate).toHaveBeenCalledTimes(1);
      assertNoMutation();
    },
  );

  it.each(operations)(
    'delegates authenticated $name to the correct service',
    async operation => {
      const response = await request(app.getHttpServer())
        [operation.method](`/api/v1${operation.path}`)
        .set('Authorization', 'Bearer synthetic.token.value')
        .send(operation.body)
        .expect(operation.status);

      expect(response.body).toEqual(RESULT);
      expect(response.headers['cache-control']).toBe('no-store');

      expect(mocks.authenticate).toHaveBeenCalledTimes(1);

      const authRequest = mocks.authenticate.mock.calls[0]![0];

      expect(authRequest.headers.authorization)
        .toBe('Bearer synthetic.token.value');

      expect(operation.service).toHaveBeenCalledTimes(1);

      if (operation.name === 'create') {
        expect(operation.service)
          .toHaveBeenCalledWith(PRISMA, AUTH, DRAFT);
      } else if (operation.name === 'configure') {
        expect(operation.service)
          .toHaveBeenCalledWith(PRISMA, AUTH, ID, CONFIG);
      } else {
        expect(operation.service)
          .toHaveBeenCalledWith(PRISMA, AUTH, ID);
      }

      for (const other of operations) {
        if (other.name !== operation.name) {
          expect(other.service).not.toHaveBeenCalled();
        }
      }

      expect(PRISMA.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each(operations)(
    'preserves transactional authorization denial for $name',
    async operation => {
      operation.service.mockRejectedValue(
        new ForbiddenException('Auction permission denied.'),
      );

      await request(app.getHttpServer())
        [operation.method](`/api/v1${operation.path}`)
        .send(operation.body)
        .expect(403);

      expect(operation.service).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    'hostUserId',
    'userId',
    'sessionId',
    'emailVerified',
    'format',
    'status',
    'visibility',
    'datasetId',
    'rulebookId',
  ])('rejects injected draft field %s', async field => {
    await request(app.getHttpServer())
      .post('/api/v1/auctions/fresh-squad')
      .send({
        ...DRAFT,
        [field]: 'untrusted-client-value',
      })
      .expect(400);

    assertNoMutation();
  });

  it.each(['name', 'leagueId', 'season'] as const)(
    'rejects missing draft field %s',
    async field => {
      const body: Record<string, unknown> = { ...DRAFT };
      delete body[field];

      await request(app.getHttpServer())
        .post('/api/v1/auctions/fresh-squad')
        .send(body)
        .expect(400);

      assertNoMutation();
    },
  );

  it.each(operations.slice(1))(
    'rejects invalid auction ID for $name',
    async operation => {
      const path = operation.path.replace(ID, 'invalid-id');

      await request(app.getHttpServer())
        [operation.method](`/api/v1${path}`)
        .send(operation.body)
        .expect(400);

      assertNoMutation();
    },
  );

  it.each(operations.slice(2))(
    'rejects unexpected body fields for $name',
    async operation => {
      await request(app.getHttpServer())
        [operation.method](`/api/v1${operation.path}`)
        .send({ hostUserId: 'untrusted-host' })
        .expect(400);

      assertNoMutation();
    },
  );

  it.each(operations.slice(1))(
    'normalizes uppercase auction ID for $name',
    async operation => {
      const path = operation.path.replace(
        ID,
        ID.toUpperCase(),
      );

      await request(app.getHttpServer())
        [operation.method](`/api/v1${path}`)
        .send(operation.body)
        .expect(operation.status);

      expect(operation.service.mock.calls[0]![2])
        .toBe(ID);
    },
  );

  it('does not expose an activation endpoint', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/auctions/${ID}/start`)
      .send({})
      .expect(404);

    assertNoMutation();
  });

  it('does not expose snapshot publication', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auctions/fresh-squad/publish')
      .send({})
      .expect(404);

    assertNoMutation();
  });
});

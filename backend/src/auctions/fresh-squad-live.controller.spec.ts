import 'reflect-metadata';

import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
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

import { AuctionsService } from './auctions.service.js';

import {
  FreshSquadLiveController,
} from './fresh-squad-live.controller.js';

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TEAM = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff';

const AUTH = Object.freeze({
  identity: Object.freeze({
    userId: 'trusted-user',
    sessionId: 'trusted-session',
  }),
});

const RESULT = Object.freeze({
  auctionId: ID,
  synthetic: true,
});

const authenticate = vi.fn();

const service = {
  activateAuthorizedFreshSquadAuction: vi.fn(),
  controlAuthorizedFreshSquadPause: vi.fn(),
  declareAuthorizedFreshSquadComplete: vi.fn(),
  readAuthorizedFreshSquadSnapshot: vi.fn(),
  closeAuthorizedFreshSquadAuction: vi.fn(),
};

const operations = [
  {
    name: 'activate',
    path: 'activate',
    verb: 'POST',
    mock: service.activateAuthorizedFreshSquadAuction,
    args: [],
  },
  {
    name: 'pause',
    path: 'pause',
    verb: 'POST',
    mock: service.controlAuthorizedFreshSquadPause,
    args: ['PAUSE'],
  },
  {
    name: 'resume',
    path: 'resume',
    verb: 'POST',
    mock: service.controlAuthorizedFreshSquadPause,
    args: ['RESUME'],
  },
  {
    name: 'declare',
    path: `teams/${TEAM}/declare-complete`,
    verb: 'POST',
    mock: service.declareAuthorizedFreshSquadComplete,
    args: [TEAM],
  },
  {
    name: 'snapshot',
    path: 'snapshot',
    verb: 'GET',
    mock: service.readAuthorizedFreshSquadSnapshot,
    args: [],
  },
  {
    name: 'close',
    path: 'close',
    verb: 'POST',
    mock: service.closeAuthorizedFreshSquadAuction,
    args: [],
  },
];

describe('Dedicated Fresh Squad live HTTP boundary', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FreshSquadLiveController],
      providers: [
        {
          provide: AuctionsService,
          useValue: service,
        },
        {
          provide: AuthenticatedSessionService,
          useValue: { requireActiveSession: authenticate },
        },
      ],
    }).compile();

    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();

    authenticate.mockResolvedValue(AUTH);

    for (const mock of Object.values(service)) {
      mock.mockResolvedValue(RESULT);
    }
  });

  function send(
    operation: typeof operations[number],
    id = ID,
    path = operation.path,
  ) {
    const url = `/api/v1/auctions/${id}/fresh-squad/live/${path}`;
    const client = request(app.getHttpServer());

    return operation.verb === 'GET'
      ? client.get(url)
      : client.post(url);
  }

  function assertNoServiceCall() {
    for (const mock of Object.values(service)) {
      expect(mock).not.toHaveBeenCalled();
    }
  }

  describe.each(operations)('$name', operation => {
    it('delegates only trusted authentication and validated IDs', async () => {
      const response = await send(operation)
        .set('Authorization', 'Bearer synthetic.token.value')
        .expect(200);

      expect(response.body).toEqual(RESULT);
      expect(response.headers['cache-control']).toBe('no-store');

      expect(authenticate).toHaveBeenCalledTimes(1);

      expect(operation.mock).toHaveBeenCalledExactlyOnceWith(
        AUTH, ID, ...operation.args,
      );

      for (const mock of Object.values(service)) {
        if (mock !== operation.mock) {
          expect(mock).not.toHaveBeenCalled();
        }
      }
    });

    it('rejects unauthenticated requests before service access', async () => {
      authenticate.mockRejectedValueOnce(
        new UnauthorizedException('Invalid session.'),
      );

      await send(operation).expect(401);
      assertNoServiceCall();
    });

    it('preserves transactional authorization denial', async () => {
      operation.mock.mockRejectedValueOnce(
        new ForbiddenException('Access denied.'),
      );

      await send(operation).expect(403);
      expect(operation.mock).toHaveBeenCalledTimes(1);
    });

    it('preserves domain and concurrency conflicts', async () => {
      operation.mock.mockRejectedValueOnce(
        new ConflictException('Invalid auction state.'),
      );

      await send(operation).expect(409);
      expect(operation.mock).toHaveBeenCalledTimes(1);
    });

    it('rejects malformed auction IDs', async () => {
      await send(operation, 'invalid-id').expect(400);
      assertNoServiceCall();
    });

    it('normalizes uppercase auction IDs', async () => {
      await send(operation, ID.toUpperCase()).expect(200);

      expect(operation.mock).toHaveBeenCalledExactlyOnceWith(
        AUTH, ID, ...operation.args,
      );
    });
  });

  describe.each(
    operations.filter(operation => operation.verb === 'POST'),
  )('$name body validation', operation => {
    it.each([
      { userId: 'forged-user' },
      { sessionId: 'forged-session' },
      { teamId: TEAM },
      { role: 'HOST' },
      { action: 'RESUME' },
      { amount: 100 },
      [],
    ])('rejects unexpected body %j', async body => {
      await send(operation).send(body).expect(400);
      assertNoServiceCall();
    });

    it('accepts an empty JSON object', async () => {
      await send(operation).send({}).expect(200);

      expect(operation.mock).toHaveBeenCalledExactlyOnceWith(
        AUTH, ID, ...operation.args,
      );
    });
  });

  it('rejects malformed declaration team IDs', async () => {
    const operation = operations.find(
      item => item.name === 'declare',
    )!;

    await send(
      operation,
      ID,
      'teams/invalid-team/declare-complete',
    ).expect(400);

    assertNoServiceCall();
  });

  it('normalizes uppercase declaration team IDs', async () => {
    const operation = operations.find(
      item => item.name === 'declare',
    )!;

    await send(
      operation,
      ID,
      `teams/${TEAM.toUpperCase()}/declare-complete`,
    ).expect(200);

    expect(operation.mock).toHaveBeenCalledExactlyOnceWith(
      AUTH, ID, TEAM,
    );
  });
});

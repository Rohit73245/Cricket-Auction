import 'reflect-metadata';

import {
  BadRequestException,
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

import { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../prisma.service.js';

import {
  AuthenticatedSessionService,
  type AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type { AuctionsGateway } from './auctions.gateway.js';

import { AuctionsService } from './auctions.service.js';

import {
  FreshSquadLiveController,
} from './fresh-squad-live.controller.js';

import {
  placeAuthorizedFreshSquadBid,
} from './fresh-squad-authorized-bid.js';

vi.mock('./fresh-squad-authorized-bid.js', () => ({
  placeAuthorizedFreshSquadBid: vi.fn(),
}));

const AUCTION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
const PLAYER = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
const TEAM = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000003';

const AUTH = Object.freeze({
  identity: Object.freeze({
    userId: 'synthetic-user',
    sessionId: 'synthetic-session',
  }),
}) as unknown as AuthenticatedSession;

const BODY = Object.freeze({
  auctionPlayerId: PLAYER,
  teamId: TEAM,
  amount: 100,
});

const INPUT = Object.freeze({
  auctionId: AUCTION,
  ...BODY,
});

const RESULT = Object.freeze({
  bidId: 'synthetic-bid',
  auctionId: AUCTION,
  auctionPlayerId: PLAYER,
  teamId: TEAM,
  amount: '100',
  biddingEndsAt: '2026-12-30T12:00:30.000Z',
});

const adapter = vi.mocked(placeAuthorizedFreshSquadBid);

describe('Authorized bid service integration', () => {
  function fixture() {
    const prisma = {
      $transaction: vi.fn(),
    } as unknown as PrismaService;

    const gateway = {} as AuctionsGateway;

    return {
      prisma,
      service: new AuctionsService(prisma, gateway),
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('delegates the exact authenticated request', async () => {
    const f = fixture();

    adapter.mockResolvedValueOnce(RESULT);

    expect(
      await f.service.placeAuthorizedFreshSquadBid(
        AUTH, INPUT,
      ),
    ).toBe(RESULT);

    expect(adapter).toHaveBeenCalledExactlyOnceWith(
      f.prisma, AUTH, INPUT,
    );

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    new ForbiddenException(),
    new BadRequestException(),
    new ConflictException(),
    new Error('Unexpected failure'),
  ])('preserves non-concurrency rejection', async error => {
    const f = fixture();

    adapter.mockRejectedValueOnce(error);

    await expect(
      f.service.placeAuthorizedFreshSquadBid(AUTH, INPUT),
    ).rejects.toBe(error);
  });

  it.each([
    ['P2034', {}],
    ['P2010', { code: '55P03' }],
    ['P2010', { code: '40001' }],
    ['P2010', { code: '40P01' }],
  ] as const)('maps concurrency conflict %s', async (code, meta) => {
    const f = fixture();

    adapter.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Synthetic conflict',
        {
          code,
          clientVersion: 'test',
          meta: { ...meta },
        },
      ),
    );

    await expect(
      f.service.placeAuthorizedFreshSquadBid(AUTH, INPUT),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Dedicated authorized bid HTTP boundary', () => {
  let app: INestApplication;

  const authenticate = vi.fn();
  const bid = vi.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FreshSquadLiveController],
      providers: [
        {
          provide: AuctionsService,
          useValue: { placeAuthorizedFreshSquadBid: bid },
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
    bid.mockResolvedValue(RESULT);
  });

  function send(id = AUCTION) {
    return request(app.getHttpServer()).post(
      `/api/v1/auctions/${id}/fresh-squad/live/bid`,
    );
  }

  it('delegates trusted identity and validated fields', async () => {
    const response = await send().send(BODY).expect(200);

    expect(response.body).toEqual(RESULT);
    expect(response.headers['cache-control']).toBe('no-store');

    expect(bid).toHaveBeenCalledExactlyOnceWith(
      AUTH, INPUT,
    );
  });

  it('rejects unauthenticated access', async () => {
    authenticate.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await send().send(BODY).expect(401);

    expect(bid).not.toHaveBeenCalled();
  });

  it.each([
    [new ForbiddenException(), 403],
    [new ConflictException(), 409],
    [new BadRequestException(), 400],
  ] as const)('preserves service rejection', async (error, status) => {
    bid.mockRejectedValueOnce(error);

    await send().send(BODY).expect(status);
  });

  it.each([
    { body: {} },
    { body: [] },
    { body: { ...BODY, userId: 'forged' } },
    { body: { ...BODY, sessionId: 'forged' } },
    { body: { ...BODY, auctionId: AUCTION } },
    { body: { ...BODY, role: 'HOST' } },
    { body: { ...BODY, amount: '100' } },
    { body: { ...BODY, amount: 0 } },
    { body: { ...BODY, amount: -1 } },
    { body: { ...BODY, amount: null } },
    { body: { ...BODY, teamId: 'invalid' } },
    { body: { ...BODY, auctionPlayerId: 'invalid' } },
    { body: { teamId: TEAM, amount: 100 } },
    { body: { auctionPlayerId: PLAYER, amount: 100 } },
    { body: { auctionPlayerId: PLAYER, teamId: TEAM } },
  ])('rejects invalid request %j', async ({ body }) => {
    await send().send(body).expect(400);

    expect(bid).not.toHaveBeenCalled();
  });

  it('rejects malformed auction ID', async () => {
    await send('invalid').send(BODY).expect(400);

    expect(bid).not.toHaveBeenCalled();
  });

  it('normalizes uppercase identifiers', async () => {
    await send(AUCTION.toUpperCase()).send({
      auctionPlayerId: PLAYER.toUpperCase(),
      teamId: TEAM.toUpperCase(),
      amount: 100,
    }).expect(200);

    expect(bid).toHaveBeenCalledExactlyOnceWith(
      AUTH, INPUT,
    );
  });
});

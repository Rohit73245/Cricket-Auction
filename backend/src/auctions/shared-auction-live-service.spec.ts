import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type { AuctionsGateway } from './auctions.gateway.js';

import { AuctionsService } from './auctions.service.js';

import { activateAuthorizedFreshSquadAuction } from './fresh-squad-activation-prisma.js';
import { controlAuthorizedAuctionPause } from './shared-auction-pause-prisma.js';
import { declareAuthorizedFreshSquadComplete } from './shared-auction-squad-declaration-prisma.js';
import { readAuthorizedFreshSquadSnapshot } from './shared-auction-authorized-snapshot.js';

vi.mock('./fresh-squad-activation-prisma.js', () => ({
  activateAuthorizedFreshSquadAuction: vi.fn(),
}));

vi.mock('./shared-auction-pause-prisma.js', () => ({
  controlAuthorizedAuctionPause: vi.fn(),
}));

vi.mock('./shared-auction-squad-declaration-prisma.js', () => ({
  declareAuthorizedFreshSquadComplete: vi.fn(),
}));

vi.mock('./shared-auction-authorized-snapshot.js', () => ({
  readAuthorizedFreshSquadSnapshot: vi.fn(),
}));


const AUCTION = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-000000000002';

const authenticated = Object.freeze({
  identity: Object.freeze({
    userId: 'synthetic-user',
    sessionId: 'synthetic-session',
    expiresAt: 2000000000,
  }),
}) as unknown as AuthenticatedSession;

const result = Object.freeze({
  auctionId: AUCTION,
  synthetic: true,
});

function fixture() {
  const prisma = Object.freeze({
    $transaction: vi.fn(() => {
      throw new Error('Direct database access prohibited.');
    }),
  }) as unknown as PrismaService;

  const gateway = Object.freeze({}) as unknown as AuctionsGateway;

  return {
    prisma,
    service: new AuctionsService(prisma, gateway),
  };
}

const operations = [
  {
    name: 'activation',
    adapter: vi.mocked(activateAuthorizedFreshSquadAuction),
    args: [],
    invoke: (service: AuctionsService) =>
      service.activateAuthorizedFreshSquadAuction(
        authenticated, AUCTION,
      ),
  },
  {
    name: 'pause',
    adapter: vi.mocked(controlAuthorizedAuctionPause),
    args: ['PAUSE'],
    invoke: (service: AuctionsService) =>
      service.controlAuthorizedFreshSquadPause(
        authenticated, AUCTION, 'PAUSE',
      ),
  },
  {
    name: 'resume',
    adapter: vi.mocked(controlAuthorizedAuctionPause),
    args: ['RESUME'],
    invoke: (service: AuctionsService) =>
      service.controlAuthorizedFreshSquadPause(
        authenticated, AUCTION, 'RESUME',
      ),
  },
  {
    name: 'declaration',
    adapter: vi.mocked(declareAuthorizedFreshSquadComplete),
    args: [TEAM],
    invoke: (service: AuctionsService) =>
      service.declareAuthorizedFreshSquadComplete(
        authenticated, AUCTION, TEAM,
      ),
  },
  {
    name: 'snapshot',
    adapter: vi.mocked(readAuthorizedFreshSquadSnapshot),
    args: [],
    invoke: (service: AuctionsService) =>
      service.readAuthorizedFreshSquadSnapshot(
        authenticated, AUCTION,
      ),
  },
];

describe('Internal authorized Fresh Squad service adapters', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe.each(operations)('$name', operation => {
    it('delegates exact trusted arguments and preserves result', async () => {
      const f = fixture();

      // Synthetic sentinel tests delegation only, not domain validation.
      operation.adapter.mockResolvedValueOnce(result as never);

      expect(await operation.invoke(f.service)).toBe(result);

      expect(operation.adapter).toHaveBeenCalledExactlyOnceWith(
        f.prisma,
        authenticated,
        AUCTION,
        ...operation.args,
      );

      expect(f.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('preserves authorization rejection', async () => {
      const f = fixture();
      const failure = new ForbiddenException('Access denied');

      operation.adapter.mockRejectedValueOnce(failure);

      await expect(
        operation.invoke(f.service),
      ).rejects.toBe(failure);

      expect(operation.adapter).toHaveBeenCalledTimes(1);
    });

    it('preserves domain integrity rejection', async () => {
      const f = fixture();
      const failure = new ConflictException('Invalid auction state');

      operation.adapter.mockRejectedValueOnce(failure);

      await expect(
        operation.invoke(f.service),
      ).rejects.toBe(failure);
    });

    it.each([
      ['P2034', {}],
      ['P2010', { code: '55P03' }],
      ['P2010', { code: '40001' }],
      ['P2010', { code: '40P01' }],
      ['P2010', {
        driverAdapterError: {
          cause: { originalCode: '55P03' },
        },
      }],
      ['P2010', {
        driverAdapterError: {
          cause: { originalCode: '40001' },
        },
      }],
      ['P2010', {
        driverAdapterError: {
          cause: { originalCode: '40P01' },
        },
      }],
    ] as const)(
      'maps recognized concurrency conflict %s',
      async (code, meta) => {
        const f = fixture();

        const failure = new Prisma.PrismaClientKnownRequestError(
          'Synthetic concurrency failure',
          {
            code,
            clientVersion: 'test',
            meta: { ...meta },
          },
        );

        operation.adapter.mockRejectedValueOnce(failure);

        await expect(
          operation.invoke(f.service),
        ).rejects.toThrow(ConflictException);

        expect(operation.adapter).toHaveBeenCalledTimes(1);
      },
    );

    it('preserves unrelated database failures', async () => {
      const f = fixture();

      const failure = new Prisma.PrismaClientKnownRequestError(
        'Synthetic constraint failure',
        {
          code: 'P2010',
          clientVersion: 'test',
          meta: { code: '23514' },
        },
      );

      operation.adapter.mockRejectedValueOnce(failure);

      await expect(
        operation.invoke(f.service),
      ).rejects.toBe(failure);
    });

    it('preserves unexpected failures', async () => {
      const f = fixture();
      const failure = new Error('Unexpected failure');

      operation.adapter.mockRejectedValueOnce(failure);

      await expect(
        operation.invoke(f.service),
      ).rejects.toBe(failure);
    });
  });
});

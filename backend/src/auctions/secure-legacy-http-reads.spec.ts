import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  AuctionsController,
} from './auctions.controller.js';

const id = '11111111-1111-4111-8111-111111111111';

const methods = [
  'findOne',
  'getEligiblePlayers',
  'getAuctionPlayers',
  'getAuctionTeams',
] as const;

function setup() {
  const result = { authorized: true };

  const request = {
    headers: {},
    rawHeaders: [],
  } as any;

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
  };

  const service = {
    findOne: vi.fn().mockResolvedValue(result),
    getEligiblePlayers: vi.fn().mockResolvedValue(result),
    getAuctionPlayers: vi.fn().mockResolvedValue(result),
    getAuctionTeams: vi.fn().mockResolvedValue(result),
  };

  const prisma = {
    $transaction: vi.fn(
      async (operation: any) => operation(tx),
    ),
  };

  const access = {
    authenticateOptional: vi.fn().mockResolvedValue(null),
    normalizeAuctionId: vi.fn().mockReturnValue(id),
    authorizeLegacyWatch: vi.fn().mockResolvedValue(undefined),
  };

  const controller = new AuctionsController(
    service as any,
    prisma as any,
    access as any,
  );

  return {
    controller,
    service,
    prisma,
    access,
    tx,
    request,
    result,
  };
}

describe('Secure legacy HTTP reads', () => {
  it.each(methods)(
    '%s authorizes before reading in the same transaction',
    async method => {
      const f = setup();

      await expect(
        f.controller[method](id, f.request),
      ).resolves.toEqual(f.result);

      expect(f.prisma.$transaction)
        .toHaveBeenCalledTimes(1);

      expect(f.access.authorizeLegacyWatch)
        .toHaveBeenCalledWith(f.tx, null, id);

      expect(f.service[method])
        .toHaveBeenCalledWith(id, f.tx);

      expect(
        f.access.authorizeLegacyWatch.mock.invocationCallOrder[0],
      ).toBeLessThan(
        f.service[method].mock.invocationCallOrder[0]!,
      );
    },
  );

  it.each(methods)(
    '%s denies unauthorized private reads',
    async method => {
      const f = setup();

      f.access.authorizeLegacyWatch.mockRejectedValue(
        new NotFoundException('Auction unavailable.'),
      );

      await expect(
        f.controller[method](id, f.request),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(f.service[method]).not.toHaveBeenCalled();
    },
  );

  it.each(methods)(
    '%s rejects invalid authentication before transaction',
    async method => {
      const f = setup();

      f.access.authenticateOptional.mockRejectedValue(
        new UnauthorizedException(),
      );

      await expect(
        f.controller[method](id, f.request),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.prisma.$transaction).not.toHaveBeenCalled();
      expect(f.service[method]).not.toHaveBeenCalled();
    },
  );

  it.each(methods)(
    '%s forwards authenticated participant evidence',
    async method => {
      const f = setup();

      const evidence = {
        identity: { userId: 'test-user' },
        session: { sessionId: 'test-session' },
      };

      f.access.authenticateOptional.mockResolvedValue(
        evidence as any,
      );

      await f.controller[method](id, f.request);

      expect(f.access.authorizeLegacyWatch)
        .toHaveBeenCalledWith(f.tx, evidence, id);
    },
  );
});

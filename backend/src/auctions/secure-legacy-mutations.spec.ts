import { describe, it, expect, vi } from 'vitest';
import { AuctionsController } from './auctions.controller.js';

const id = '11111111-1111-4111-8111-111111111111';
const teamId = '22222222-2222-4222-8222-222222222222';

const body = {
  teamId,
  amount: 5000000,
  playerId: id,
  playerIds: [id],
  leagueId: 'IPL',
  season: '2026',
  selectedTeams: ['MI', 'CSK'],
};

const cases = [
  ['updateLeagueSelection', 'CONFIGURE', true],
  ['attachLeagueRules', 'CONFIGURE', false],
  ['savePlayerPool', 'CONFIGURE', true],
  ['addPlayerToAuction', 'CONFIGURE', true],
  ['initializeTeams', 'INITIALIZE', false],
  ['startAuction', 'START', false],
  ['startBidding', 'CONTROL', false],
  ['restartBiddingTimer', 'CONTROL', false],
  ['sellPlayer', 'CONTROL', false],
  ['markPlayerUnsold', 'CONTROL', false],
  ['placeBid', 'BID', true],
] as const;

function setup(name: string) {
  const order: string[] = [];

  const actor = {
    sessionExpiresAt: Date.now() + 60000,
  };

  const authenticated = {
    identity: {
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    },
  };

  const tx = { $executeRaw: vi.fn() };
  const emit = vi.fn(() => order.push('emit'));

  const operation = vi.fn(async (...args: any[]) => {
    order.push('write');
    args.at(-1).push(emit);
    return 'ok';
  });

  const access = {
    authenticateRequired: vi.fn(async () => authenticated),
    normalizeAuctionId: vi.fn(() => id),
    authorizeLegacyMutation: vi.fn(async () => {
      order.push('authorize');
      return actor;
    }),
  };

  const prisma = {
    $transaction: vi.fn(async (work: any) => {
      const result = await work(tx);
      order.push('commit');
      return result;
    }),
  };

  const controller = new AuctionsController(
    { [name]: operation } as any,
    prisma as any,
    access as any,
  );

  return {
    controller, actor, authenticated, tx,
    emit, operation, access, prisma, order,
  };
}

describe.each(cases)(
  '%s authorization',
  (name, permission, hasBody) => {
    function invoke(x: ReturnType<typeof setup>) {
      return (x.controller as any)[name](
        id,
        ...(hasBody ? [body] : []),
        {},
      );
    }

    it('uses same transaction and emits only after commit', async () => {
      const x = setup(name);

      await expect(invoke(x)).resolves.toBe('ok');

      expect(x.access.authorizeLegacyMutation)
        .toHaveBeenCalledWith(
          x.tx,
          x.authenticated,
          id,
          permission,
          name === 'placeBid' ? teamId : undefined,
        );

      expect(x.operation.mock.calls[0].at(-2)).toBe(x.tx);

      expect(x.order).toEqual([
        'authorize', 'write', 'commit', 'emit',
      ]);
    });

    it('denies without writes', async () => {
      const x = setup(name);

      x.access.authorizeLegacyMutation
        .mockRejectedValueOnce(new Error('denied'));

      await expect(invoke(x)).rejects.toThrow('denied');

      expect(x.operation).not.toHaveBeenCalled();
      expect(x.emit).not.toHaveBeenCalled();
    });

    it('does not emit on commit failure', async () => {
      const x = setup(name);

      x.prisma.$transaction.mockImplementationOnce(
        async work => {
          await work(x.tx);
          throw new Error('commit failed');
        },
      );

      await expect(invoke(x)).rejects.toThrow('commit failed');
      expect(x.emit).not.toHaveBeenCalled();
    });

    it('rejects expiry during mutation', async () => {
      const x = setup(name);

      x.operation.mockImplementationOnce(
        async (...args: any[]) => {
          args.at(-1).push(x.emit);
          x.actor.sessionExpiresAt = 0;
          return 'ok';
        },
      );

      await expect(invoke(x)).rejects.toThrow();

      expect(x.emit).not.toHaveBeenCalled();
      expect(x.order).not.toContain('commit');
    });
  },
);

import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  AuctionAccessService,
} from './auction-access.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

const auctionId =
  '11111111-1111-4111-8111-111111111111';

const userId =
  '22222222-2222-4222-8222-222222222222';

const sessionId =
  '33333333-3333-4333-8333-333333333333';

const teamId =
  '44444444-4444-4444-8444-444444444444';

const authenticated = {
  identity: {
    userId,
    sessionId,
    expiresAt: Math.floor(Date.now() / 1000) + 600,
  },
  session: {
    userId,
    sessionId,
  },
} as any;

const actor = {
  userId,
  sessionId,
  emailVerified: true,
  sessionExpiresAt: Date.now() + 600000,
  auctionId,
  permission: 'WATCH',
  teamId: null,
} as const;

function setup(overrides: Record<string, unknown> = {}) {
  const auction = {
    id: auctionId,
    format: null,
    visibility: 'PUBLIC',
    hostUserId: userId,
    ...overrides,
  };

  const sessions = {
    requireActiveSession: vi.fn()
      .mockResolvedValue(authenticated),
  };

  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValue([{ id: auctionId }]),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
  };

  const service = new AuctionAccessService(
    sessions as any,
  );

  return {
    service,
    sessions,
    tx,
    transaction: tx as any,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(authorizeAuctionTransaction)
    .mockResolvedValue(actor);
});

describe('Shared auction access authorization', () => {
  it('allows absent HTTP credentials for optional authentication',
    async () => {
      const { service, sessions } = setup();

      await expect(service.authenticateOptional({
        headers: {},
        rawHeaders: [],
      })).resolves.toBeNull();

      expect(sessions.requireActiveSession)
        .not.toHaveBeenCalled();
    },
  );

  it('delegates supplied HTTP credentials', async () => {
    const { service, sessions } = setup();

    const request = {
      headers: {
        authorization: 'Bearer aaa.bbb.ccc',
      },
      rawHeaders: [
        'Authorization',
        'Bearer aaa.bbb.ccc',
      ],
    };

    await expect(service.authenticateOptional(request))
      .resolves.toBe(authenticated);

    expect(sessions.requireActiveSession)
      .toHaveBeenCalledWith(request);
  });

  it('rejects duplicate authorization headers', async () => {
    const { service, sessions } = setup();

    await expect(service.authenticateOptional({
      headers: {
        authorization: 'Bearer aaa.bbb.ccc',
      },
      rawHeaders: [
        'Authorization', 'Bearer aaa.bbb.ccc',
        'authorization', 'Bearer aaa.bbb.ccc',
      ],
    })).rejects.toBeInstanceOf(UnauthorizedException);

    expect(sessions.requireActiveSession)
      .not.toHaveBeenCalled();
  });

  it('delegates required authentication', async () => {
    const { service, sessions } = setup();

    const request = {
      headers: {},
      rawHeaders: [],
    };

    sessions.requireActiveSession.mockRejectedValue(
      new UnauthorizedException(),
    );

    await expect(service.authenticateRequired(request))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(sessions.requireActiveSession)
      .toHaveBeenCalledWith(request);
  });

  it('does not downgrade invalid supplied credentials to anonymous',
    async () => {
      const { service, sessions } = setup();

      sessions.requireActiveSession.mockRejectedValue(
        new UnauthorizedException(),
      );

      await expect(service.authenticateOptional({
        headers: {
          authorization: 'Bearer aaa.bbb.ccc',
        },
        rawHeaders: [
          'Authorization', 'Bearer aaa.bbb.ccc',
        ],
      })).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('allows absent WebSocket credentials', async () => {
    const { service, sessions } = setup();

    await expect(service.authenticateSocketToken(undefined))
      .resolves.toBeNull();

    expect(sessions.requireActiveSession)
      .not.toHaveBeenCalled();
  });

  it.each([
    null,
    '',
    123,
    {},
    'invalid-token',
    'aaa.bbb.ccc ',
    'a'.repeat(4097),
  ])('rejects malformed socket credential %s', async token => {
    const { service, sessions } = setup();

    await expect(service.authenticateSocketToken(token))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(sessions.requireActiveSession)
      .not.toHaveBeenCalled();
  });

  it('validates socket credentials through existing authentication',
    async () => {
      const { service, sessions } = setup();

      await expect(
        service.authenticateSocketToken('aaa.bbb.ccc'),
      ).resolves.toBe(authenticated);

      expect(sessions.requireActiveSession)
        .toHaveBeenCalledWith({
          headers: {
            authorization: 'Bearer aaa.bbb.ccc',
          },
          rawHeaders: [
            'Authorization', 'Bearer aaa.bbb.ccc',
          ],
        });
    },
  );

  it('rejects malformed auction identifiers', () => {
    const { service } = setup();

    expect(() => service.normalizeAuctionId('invalid'))
      .toThrow(NotFoundException);
  });

  it('allows anonymous public viewing after parent lock',
    async () => {
      const { service, tx, transaction } = setup();

      await expect(service.authorizeLegacyWatch(
        transaction, null, auctionId,
      )).resolves.toBeNull();

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

      expect(
        tx.$queryRaw.mock.invocationCallOrder[0],
      ).toBeLessThan(
        tx.auction.findUnique.mock.invocationCallOrder[0]!,
      );

      expect(authorizeAuctionTransaction)
        .not.toHaveBeenCalled();
    },
  );

  it('denies anonymous private viewing', async () => {
    const { service, transaction } = setup({
      visibility: 'PRIVATE',
    });

    await expect(service.authorizeLegacyWatch(
      transaction, null, auctionId,
    )).rejects.toBeInstanceOf(NotFoundException);
  });

  it('denies viewing when parent lock finds no auction',
    async () => {
      const { service, tx, transaction } = setup();

      tx.$queryRaw.mockResolvedValue([]);

      await expect(service.authorizeLegacyWatch(
        transaction, null, auctionId,
      )).rejects.toBeInstanceOf(NotFoundException);

      expect(tx.auction.findUnique)
        .not.toHaveBeenCalled();
    },
  );

  it('delegates authenticated private viewing',
    async () => {
      const { service, transaction } = setup({
        visibility: 'PRIVATE',
      });

      const sessionExpiresAt =
        await service.authorizeLegacyWatch(
          transaction, authenticated, auctionId,
        );

      const authorizationActor =
        await vi.mocked(authorizeAuctionTransaction)
          .mock.results.at(-1)?.value;

      expect(authorizationActor).toBeDefined();

      expect(sessionExpiresAt).toBe(
        authorizationActor.sessionExpiresAt,
      );

      expect(Number.isSafeInteger(sessionExpiresAt))
        .toBe(true);

      expect(sessionExpiresAt).toBeGreaterThan(Date.now());

      expect(authorizeAuctionTransaction)
        .toHaveBeenCalledWith(
          transaction,
          authenticated,
          { auctionId, permission: 'WATCH' },
        );
    },
  );

  it('conceals private permission denial', async () => {
    const { service, transaction } = setup({
      visibility: 'PRIVATE',
    });

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValue(new ForbiddenException());

    await expect(service.authorizeLegacyWatch(
      transaction, authenticated, auctionId,
    )).rejects.toBeInstanceOf(NotFoundException);
  });

  it('preserves authentication infrastructure failures',
    async () => {
      const { service, transaction } = setup();

      vi.mocked(authorizeAuctionTransaction)
        .mockRejectedValue(new ServiceUnavailableException());

      await expect(service.authorizeLegacyWatch(
        transaction, authenticated, auctionId,
      )).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    },
  );

  it.each([
    'FRESH_SQUAD',
    'OFFICIAL_RETENTION',
    'CUSTOM_RETENTION',
    undefined,
  ])('denies legacy viewing of format %s', async format => {
    const { service, transaction } = setup({ format });

    await expect(service.authorizeLegacyWatch(
      transaction, null, auctionId,
    )).rejects.toBeInstanceOf(NotFoundException);

    await expect(service.authorizeLegacyWatch(
      transaction, authenticated, auctionId,
    )).rejects.toBeInstanceOf(NotFoundException);
  });

  it('delegates host mutation authorization', async () => {
    const { service, transaction } = setup();

    await expect(service.authorizeLegacyMutation(
      transaction,
      authenticated,
      auctionId,
      'CONTROL',
    )).resolves.toBe(actor);

    expect(authorizeAuctionTransaction)
      .toHaveBeenCalledWith(
        transaction,
        authenticated,
        {
          auctionId,
          permission: 'CONTROL',
          teamId: undefined,
        },
      );
  });

  it('denies ownerless legacy mutations', async () => {
    const { service, transaction } = setup({
      hostUserId: null,
    });

    await expect(service.authorizeLegacyMutation(
      transaction,
      authenticated,
      auctionId,
      'CONTROL',
    )).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies formatted legacy mutations', async () => {
    const { service, transaction } = setup({
      format: 'FRESH_SQUAD',
    });

    await expect(service.authorizeLegacyMutation(
      transaction,
      authenticated,
      auctionId,
      'START',
    )).rejects.toBeInstanceOf(NotFoundException);
  });

  it('passes the requested team into bid authorization',
    async () => {
      const { service, transaction } = setup();

      await service.authorizeLegacyMutation(
        transaction,
        authenticated,
        auctionId,
        'BID',
        teamId,
      );

      expect(authorizeAuctionTransaction)
        .toHaveBeenCalledWith(
          transaction,
          authenticated,
          {
            auctionId,
            permission: 'BID',
            teamId,
          },
        );
    },
  );

  it('rejects invalid mutation permissions', async () => {
    const { service, transaction } = setup();

    await expect(service.authorizeLegacyMutation(
      transaction,
      authenticated,
      auctionId,
      'WATCH' as any,
    )).rejects.toBeInstanceOf(ForbiddenException);

    expect(authorizeAuctionTransaction)
      .not.toHaveBeenCalled();
  });
});

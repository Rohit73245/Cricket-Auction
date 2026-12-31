import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { AuctionsController } from './auctions.controller.js';
import { AuctionsService } from './auctions.service.js';
import { lockAndValidateAuctionActor } from './auction-locked-session.js';

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

const userId = '11111111-1111-4111-8111-111111111111';

const authenticated = {
  identity: {
    userId,
    expiresAt: Math.floor(Date.now() / 1000) + 600,
  },
  session: {},
};

const actor = {
  userId,
  sessionId: '22222222-2222-4222-8222-222222222222',
  emailVerified: true,
  sessionExpiresAt: Date.now() + 600000,
};

const dto = {
  name: 'Synthetic auction',
  mode: 'CUSTOM',
  visibility: 'PRIVATE',
} as any;

function setup() {
  const request = {} as any;

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({
        hostUserId: userId,
      }),
    },
    leagueRules: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };

  const prisma = {
    $transaction: vi.fn(
      async (operation: any) => operation(tx),
    ),
  };

  const access = {
    authenticateOptional: vi.fn().mockResolvedValue(null),
    authenticateRequired: vi.fn().mockResolvedValue(authenticated),
  };

  const service = new AuctionsService(
    prisma as any,
    {} as any,
  );

  const controller = new AuctionsController(
    service,
    prisma as any,
    access as any,
  );

  return { controller, service, prisma, access, tx, request };
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(lockAndValidateAuctionActor)
    .mockResolvedValue(actor);
});

describe('Secure legacy auction listing and creation', () => {
  it('lists only public legacy auctions anonymously', async () => {
    const f = setup();

    await f.controller.findAll(f.request);

    expect(f.tx.auction.findMany).toHaveBeenCalledWith({
      where: {
        format: null,
        OR: [{ visibility: 'PUBLIC' }],
      },
      orderBy: { createdAt: 'desc' },
    });

    expect(lockAndValidateAuctionActor)
      .not.toHaveBeenCalled();
  });

  it('includes only authorized private participant scopes', async () => {
    const f = setup();

    f.access.authenticateOptional
      .mockResolvedValue(authenticated as any);

    await f.controller.findAll(f.request);

    expect(lockAndValidateAuctionActor)
      .toHaveBeenCalledWith(f.tx, authenticated);

    expect(f.tx.auction.findMany).toHaveBeenCalledWith({
      where: {
        format: null,
        OR: [
          { visibility: 'PUBLIC' },
          {
            visibility: 'PRIVATE',
            OR: [
              { hostUserId: userId },
              {
                memberships: {
                  some: {
                    userId,
                    role: { in: ['CO_HOST', 'SPECTATOR'] },
                  },
                },
              },
              {
                auctionTeams: {
                  some: { ownerUserId: userId },
                },
              },
            ],
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('rejects invalid listing credentials', async () => {
    const f = setup();

    f.access.authenticateOptional.mockRejectedValue(
      new UnauthorizedException(),
    );

    await expect(f.controller.findAll(f.request))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.auction.findMany).not.toHaveBeenCalled();
  });

  it('denies unauthenticated creation', async () => {
    const f = setup();

    f.access.authenticateRequired.mockRejectedValue(
      new UnauthorizedException(),
    );

    await expect(f.controller.create(dto, f.request))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.tx.auction.create).not.toHaveBeenCalled();
  });

  it('denies creation by unverified users', async () => {
    const f = setup();

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        ...actor,
        emailVerified: false,
      });

    await expect(f.controller.create(dto, f.request))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(f.tx.auction.create).not.toHaveBeenCalled();
  });

  it.each(['CUSTOM', 'EXISTING_LEAGUE'])(
    'binds verified ownership during %s creation',
    async mode => {
      const f = setup();

      await f.controller.create({
        ...dto,
        mode,
        leagueId: 'TEST',
        season: 'SYNTHETIC',
        hostUserId: 'untrusted-input',
      }, f.request);

      expect(f.tx.auction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            hostUserId: userId,
            mode,
          }),
        }),
      );

      expect(
        vi.mocked(lockAndValidateAuctionActor)
          .mock.invocationCallOrder[0],
      ).toBeLessThan(
        f.tx.auction.create.mock.invocationCallOrder[0]!,
      );
    },
  );

  it('rejects an inconsistent persisted owner', async () => {
    const f = setup();

    f.tx.auction.create.mockResolvedValue({
      hostUserId: 'unexpected-owner',
    });

    await expect(f.controller.create(dto, f.request))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects an expired locked session before creation', async () => {
    const f = setup();

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        ...actor,
        sessionExpiresAt: Date.now() - 1000,
      });

    await expect(f.controller.create(dto, f.request))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.auction.create).not.toHaveBeenCalled();
  });

  it('rejects session expiry after the creation write', async () => {
    const f = setup();

    const expiringActor = { ...actor };

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue(expiringActor);

    f.tx.auction.create.mockImplementation(async () => {
      expiringActor.sessionExpiresAt = Date.now() - 1000;
      return { hostUserId: userId };
    });

    await expect(f.controller.create(dto, f.request))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.tx.auction.create).toHaveBeenCalledTimes(1);
  });
});

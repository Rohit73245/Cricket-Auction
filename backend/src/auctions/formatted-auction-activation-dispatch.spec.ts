import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma.service.js';
import type { AuctionsGateway } from './auctions.gateway.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

const mocks = vi.hoisted(() => ({
  fresh: vi.fn(),
  official: vi.fn(),
  custom: vi.fn(),
}));

vi.mock('./fresh-squad-activation-prisma.js', () => ({
  activateAuthorizedFreshSquadAuction: mocks.fresh,
}));

vi.mock('./retention-queue-finalization.service.js', () => ({
  activateAuthorizedOfficialRetentionAuction: mocks.official,
  activateAuthorizedCustomRetentionAuction: mocks.custom,
}));

import { AuctionsService } from './auctions.service.js';


const customFreshActivation = vi.hoisted(() => vi.fn());

vi.mock('./fully-customised-fresh-squad-activation.js', () => ({
  activateAuthorizedCustomFreshSquadAuction: customFreshActivation,
}));

describe('Formatted auction activation dispatch', () => {
  const auctionId = '11111111-1111-4111-8111-111111111111';

  const prisma = {} as PrismaService;
  const gateway = {} as AuctionsGateway;

  const authenticated = {} as AuthenticatedSession;

  const service = new AuctionsService(prisma, gateway);

  const result = Object.freeze({ status: 'ACTIVE' });

  beforeEach(() => {
    vi.resetAllMocks();

    mocks.fresh.mockResolvedValue(result);
    mocks.official.mockResolvedValue(result);
    mocks.custom.mockResolvedValue(result);
  });

  it('reuses the Existing League Fresh Squad activation boundary', async () => {
    await expect(service.activateAuthorizedFormattedAuction(
      authenticated,
      auctionId,
      'EXISTING_LEAGUE',
      'FRESH_SQUAD',
    )).resolves.toBe(result);

    expect(mocks.fresh).toHaveBeenCalledWith(
      prisma, authenticated, auctionId,
    );

    expect(mocks.official).not.toHaveBeenCalled();
    expect(mocks.custom).not.toHaveBeenCalled();
  });

  it('uses the existing Official Retention activation boundary', async () => {
    await expect(service.activateAuthorizedFormattedAuction(
      authenticated,
      auctionId,
      'EXISTING_LEAGUE',
      'OFFICIAL_RETENTION',
    )).resolves.toBe(result);

    expect(mocks.official).toHaveBeenCalledWith(
      prisma, authenticated, auctionId,
    );

    expect(mocks.fresh).not.toHaveBeenCalled();
    expect(mocks.custom).not.toHaveBeenCalled();
  });

  it.each(['EXISTING_LEAGUE', 'CUSTOM'] as const)(
    'dispatches Custom Retention for %s',
    async mode => {
      await expect(service.activateAuthorizedFormattedAuction(
        authenticated,
        auctionId,
        mode,
        'CUSTOM_RETENTION',
      )).resolves.toBe(result);

      expect(mocks.custom).toHaveBeenCalledWith(
        prisma, authenticated, auctionId, mode,
      );

      expect(mocks.fresh).not.toHaveBeenCalled();
      expect(mocks.official).not.toHaveBeenCalled();
    },
  );

  it.each(['OFFICIAL_RETENTION'] as const)(
    'rejects an unsupported CUSTOM / %s combination',
    async format => {
      await expect(service.activateAuthorizedFormattedAuction(
        authenticated,
        auctionId,
        'CUSTOM',
        format,
      )).rejects.toThrow('Unsupported formatted auction activation workflow.');

      expect(mocks.fresh).not.toHaveBeenCalled();
      expect(mocks.official).not.toHaveBeenCalled();
      expect(mocks.custom).not.toHaveBeenCalled();
    },
  );

  it('propagates transactional authorization and readiness failures', async () => {
    mocks.custom.mockRejectedValueOnce(
      new Error('Auction permission denied'),
    );

    await expect(service.activateAuthorizedFormattedAuction(
      authenticated,
      auctionId,
      'CUSTOM',
      'CUSTOM_RETENTION',
    )).rejects.toThrow('Auction permission denied');
  });

  it('dispatches Fully Customised Fresh Squad activation', async () => {
    const result = { status: 'ACTIVE' };
    customFreshActivation.mockResolvedValueOnce(result);

    await expect(
      service.activateAuthorizedFormattedAuction(
        authenticated,
        auctionId,
        'CUSTOM',
        'FRESH_SQUAD',
      ),
    ).resolves.toEqual(result);

    expect(customFreshActivation).toHaveBeenCalledTimes(1);

    expect(customFreshActivation).toHaveBeenCalledWith(
      expect.anything(),
      authenticated,
      auctionId,
    );
  });

});

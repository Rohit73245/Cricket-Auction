import { describe, expect, it } from 'vitest';

import {
  allowsAuctionPermission,
  type AuctionAuthorizationContext,
  type AuctionPermission,
} from './auction-authorization.policy.js';

const HOST = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const AUCTION = '00000000-0000-4000-8000-000000000004';
const OTHER_AUCTION = '00000000-0000-4000-8000-000000000005';

const base: AuctionAuthorizationContext = {
  actorId: HOST,
  sessionActive: true,
  emailVerified: true,
  auctionId: AUCTION,
  hostUserId: HOST,
  visibility: 'PRIVATE',
  membershipRole: null,
  teamOwnerUserId: null,
  teamAuctionId: null,
};

function check(
  permission: AuctionPermission,
  changes: Partial<AuctionAuthorizationContext> = {},
): boolean {
  return allowsAuctionPermission(
    { ...base, ...changes },
    permission,
  );
}

describe('Auction authorization policy', () => {
  const hostPermissions = [
    'CONFIGURE',
    'INITIALIZE',
    'START',
    'CONTROL',
  ] as const;

  const mutations = [
    ...hostPermissions,
    'BID',
  ] as const;

  it.each(hostPermissions)(
    'permits verified host to %s',
    permission => {
      expect(check(permission)).toBe(true);
    },
  );

  it.each(hostPermissions)(
    'rejects unrelated user attempting %s',
    permission => {
      expect(check(permission, {
        actorId: OTHER,
      })).toBe(false);
    },
  );

  it.each(hostPermissions)(
    'rejects automatic co-host authority for %s',
    permission => {
      expect(check(permission, {
        actorId: OTHER,
        membershipRole: 'CO_HOST',
      })).toBe(false);
    },
  );

  it.each(mutations)(
    'rejects inactive session for %s',
    permission => {
      expect(check(permission, {
        sessionActive: false,
      })).toBe(false);
    },
  );

  it.each(mutations)(
    'rejects unverified account for %s',
    permission => {
      expect(check(permission, {
        emailVerified: false,
      })).toBe(false);
    },
  );

  it.each(mutations)(
    'rejects anonymous mutation %s',
    permission => {
      expect(check(permission, {
        actorId: null,
        visibility: 'PUBLIC',
      })).toBe(false);
    },
  );

  it('permits verified team owner to bid', () => {
    expect(check('BID', {
      actorId: OWNER,
      teamOwnerUserId: OWNER,
      teamAuctionId: AUCTION,
    })).toBe(true);
  });

  it('rejects cross-auction team ownership', () => {
    expect(check('BID', {
      actorId: OWNER,
      teamOwnerUserId: OWNER,
      teamAuctionId: OTHER_AUCTION,
    })).toBe(false);
  });

  it('rejects bidding without team ownership', () => {
    expect(check('BID')).toBe(false);
  });

  it('rejects another team owner', () => {
    expect(check('BID', {
      actorId: OTHER,
      teamOwnerUserId: OWNER,
      teamAuctionId: AUCTION,
    })).toBe(false);
  });

  it('rejects mutation of unassigned auction', () => {
    expect(check('BID', {
      hostUserId: null,
      actorId: OWNER,
      teamOwnerUserId: OWNER,
      teamAuctionId: AUCTION,
    })).toBe(false);
  });

  it('permits anonymous public observation', () => {
    expect(check('WATCH', {
      actorId: null,
      sessionActive: false,
      emailVerified: false,
      visibility: 'PUBLIC',
    })).toBe(true);
  });

  it('rejects anonymous private observation', () => {
    expect(check('WATCH', {
      actorId: null,
      sessionActive: false,
    })).toBe(false);
  });

  it('permits unverified public observation', () => {
    expect(check('WATCH', {
      actorId: OTHER,
      emailVerified: false,
      visibility: 'PUBLIC',
    })).toBe(true);
  });

  it('permits private spectator membership', () => {
    expect(check('WATCH', {
      actorId: OTHER,
      membershipRole: 'SPECTATOR',
    })).toBe(true);
  });

  it('permits private co-host observation', () => {
    expect(check('WATCH', {
      actorId: OTHER,
      membershipRole: 'CO_HOST',
    })).toBe(true);
  });

  it('permits private host observation', () => {
    expect(check('WATCH')).toBe(true);
  });

  it('permits private team-owner observation', () => {
    expect(check('WATCH', {
      actorId: OWNER,
      teamOwnerUserId: OWNER,
      teamAuctionId: AUCTION,
    })).toBe(true);
  });

  it('rejects unrelated private observer', () => {
    expect(check('WATCH', {
      actorId: OTHER,
    })).toBe(false);
  });

  it('rejects inactive private membership', () => {
    expect(check('WATCH', {
      actorId: OTHER,
      membershipRole: 'SPECTATOR',
      sessionActive: false,
    })).toBe(false);
  });

  it('rejects invalid actor identity', () => {
    expect(check('CONFIGURE', {
      actorId: 'invalid',
    })).toBe(false);
  });

  it('rejects invalid auction identity', () => {
    expect(check('WATCH', {
      auctionId: 'invalid',
      visibility: 'PUBLIC',
    })).toBe(false);
  });

  it('rejects unknown permissions', () => {
    expect(check(
      'UNKNOWN' as AuctionPermission,
    )).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_AUTH_DESTINATION,
  isAllowedAuthDestination,
  resolveAuthDestination,
} from './auth-destination.policy';

const AUCTION_ID = '7de43117-0550-4c17-bd9c-636dd4ecf91d';

const validDestinations = [
  '/',
  '/player-stats',
  `/auctions/${AUCTION_ID}`,
  `/auctions/${AUCTION_ID}/league`,
  `/auctions/${AUCTION_ID}/team-setup`,
  `/auctions/${AUCTION_ID}/player-pool`,
  `/auctions/${AUCTION_ID}/review`,
  `/auctions/${AUCTION_ID.toUpperCase()}`,
];

const invalidDestinations: unknown[] = [
  undefined,
  null,
  false,
  true,
  0,
  123,
  {},
  [],
  ['/'],
  new String('/'),
  '',
  ' ',
  ' /',
  '/ ',
  '\t/',
  '/\n',
  '/\r',
  '/\u0000',
  '/\u007f',
  '/\u2028',
  '/\u2029',
  'https://example.com',
  'http://localhost:4200/',
  '//example.com',
  '///example.com',
  '/\\example.com',
  '\\\\example.com',
  'javascript:alert(1)',
  'data:text/html,test',
  'file:///etc/passwd',
  '%2F%2Fexample.com',
  '/%2Fexample.com',
  '/%2fexample.com',
  '/%252Fexample.com',
  '/%5Cexample.com',
  '/%00',
  '/%0a',
  '/%2e%2e',
  '/%70layer-stats',
  '/./player-stats',
  '/../player-stats',
  '/player-stats/..',
  '/player-stats/.',
  '/player-stats/',
  '/player-stats?next=https://example.com',
  '/player-stats#section',
  '/player-stats;redirect=external',
  '/player-stats(aux:login)',
  '/?returnUrl=//example.com',
  '/#fragment',
  '/login',
  '/register',
  '/auth/login',
  '/auth/register',
  '/auth/verify-email',
  '/auth/reset-password',
  '/forgot-password',
  '/unknown',
  '/dashboard',
  '/profile',
  '/PLAYER-STATS',
  'player-stats',
  'auctions',
  '/auctions',
  '/auctions/',
  '/auctions/not-a-uuid',
  '/auctions/123',
  `/auctions/${AUCTION_ID}/`,
  `/auctions/${AUCTION_ID}/unknown`,
  `/auctions/${AUCTION_ID}/login`,
  `/auctions/${AUCTION_ID}/league/extra`,
  `/auctions/${AUCTION_ID}/../login`,
  `/auctions/${AUCTION_ID}//league`,
  `/auctions/${AUCTION_ID}?next=/login`,
  `/auctions/${AUCTION_ID}#section`,
  `/auctions/${AUCTION_ID};role=host`,
  `/auctions/${AUCTION_ID}(aux:login)`,
  `/auctions/${AUCTION_ID}extra`,
  `/auctions/${AUCTION_ID.slice(0, -1)}`,
  `/auctions/${AUCTION_ID.replace('7', 'z')}`,
  '/player-stats\u200b',
  '/player-stats\u202e',
  '/' + 'a'.repeat(256),
  '/' + 'a'.repeat(10000),
];

describe('authentication destination policy', () => {
  it('uses the public home route as the default', () => {
    expect(DEFAULT_AUTH_DESTINATION).toBe('/');
  });

  for (const [index, destination] of validDestinations.entries()) {
    it(`accepts approved destination ${index + 1}: ${destination}`, () => {
      expect(isAllowedAuthDestination(destination)).toBe(true);
      expect(resolveAuthDestination(destination)).toBe(destination);
    });
  }

  for (const [index, destination] of invalidDestinations.entries()) {
    it(`rejects unsafe or unsupported destination ${index + 1}`, () => {
      expect(isAllowedAuthDestination(destination)).toBe(false);
      expect(resolveAuthDestination(destination)).toBe('/');
    });
  }

  it('does not coerce untrusted objects into strings', () => {
    let coerced = false;

    const destination = {
      toString(): string {
        coerced = true;
        return '/player-stats';
      },
    };

    expect(resolveAuthDestination(destination)).toBe('/');
    expect(coerced).toBe(false);
  });

  it('does not normalize or trim an untrusted destination', () => {
    expect(resolveAuthDestination(' /player-stats ')).toBe('/');
    expect(resolveAuthDestination('/PLAYER-STATS')).toBe('/');
  });
});

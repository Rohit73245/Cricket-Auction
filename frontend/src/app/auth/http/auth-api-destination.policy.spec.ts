import {
  isTrustedProtectedApiDestination,
} from './auth-api-destination.policy';

describe('Trusted protected API destination', () => {
  const origin = 'http://localhost:3000';

  const base = `${origin}/api/v1/auth`;

  const allowed = [
    `${origin}/api/v1/auctions`,
    `${origin}/api/v1/auctions/`,
    `${origin}/api/v1/auctions/fixture-id`,
    `${origin}/api/v1/auctions/fixture-id/bids`,
    `${origin}/api/v1/auctions/fixture-id/teams`,
    `${origin}/api/v1/players`,
    `${origin}/api/v1/players/fixture-id`,
    `${origin}/api/v1/players?page=1`,
    `${origin}/api/v1/players?name=Rohit%20Sharma`,
  ];

  for (const url of allowed) {
    it(`accepts ${url}`, () => {
      expect(
        isTrustedProtectedApiDestination(url, base),
      ).toBe(true);
    });
  }

  const rejected: unknown[] = [
    `${origin}/api/v1/auth`,
    `${origin}/api/v1/auth/refresh`,
    `${origin}/api/v1/auth/logout`,
    `${origin}/api/v1/auth/me`,
    `${origin}/api/v1/auth/login`,
    `${origin}/api/v1/auth/register`,
    `${origin}/api/v1/auth/google/login`,
    `${origin}/api/v1/auctions-fake`,
    `${origin}/api/v1/players-fake`,
    `${origin}/api/v1/auctionsOther`,
    `${origin}/api/v1/unknown`,
    `${origin}/api/v2/auctions`,
    `${origin}/api/v10/auctions`,
    `${origin}/api/v1`,
    `${origin}/`,
    'http://localhost:3001/api/v1/auctions',
    'https://localhost:3000/api/v1/auctions',
    'http://127.0.0.1:3000/api/v1/auctions',
    'http://localhost.example.invalid:3000/api/v1/auctions',
    'https://external.example.invalid/api/v1/auctions',
    'http://localhost:3000@external.example.invalid/api/v1/auctions',
    'http://user:password@localhost:3000/api/v1/auctions',
    '/api/v1/auctions',
    '//localhost:3000/api/v1/auctions',
    'api/v1/auctions',
    `${origin}/api/v1/auctions#fragment`,
    `${origin}/api/v1/auctions#`,
    `${origin}/api/v1/auctions/../auth/refresh`,
    `${origin}/api/v1/auctions/./fixture`,
    `${origin}/api/v1/auctions/%2e%2e/auth`,
    `${origin}/api/v1/auctions/%2Fauth`,
    `${origin}/api/v1/auctions/%5Cauth`,
    `${origin}/api/v1/auctions/%252e%252e/auth`,
    `${origin}/api/v1/%61uctions`,
    `${origin}/api/v1/auctions//fixture`,
    `${origin}/api/v1/auctions\\fixture`,
    ` ${origin}/api/v1/auctions`,
    `${origin}/api/v1/auctions `,
    `${origin}/api/v1/auctions\n`,
    `${origin}/api/v1/Auctions`,
    'javascript:alert(1)',
    'data:text/plain,fixture',
    '',
    null,
    undefined,
    123,
    {},
  ];

  for (const [index, url] of rejected.entries()) {
    it(`rejects unsafe destination ${index + 1}`, () => {
      expect(
        isTrustedProtectedApiDestination(url, base),
      ).toBe(false);
    });
  }

  const invalidBases: unknown[] = [
    '',
    null,
    undefined,
    123,
    {},
    '/api/v1/auth',
    `${origin}/api/v1`,
    `${origin}/api/v2/auth`,
    `${origin}/auth`,
    `${origin}/api/v1/auth/refresh`,
    `${origin}/api/v1/auth?fixture=1`,
    `${origin}/api/v1/auth?`,
    `${origin}/api/v1/auth#fixture`,
    `${origin}/api/v1/auth//`,
    `${origin}/api/v1/%61uth`,
    'http://user:password@localhost:3000/api/v1/auth',
  ];

  for (
    const [index, invalidBase]
    of invalidBases.entries()
  ) {
    it(`rejects invalid configuration ${index + 1}`, () => {
      expect(
        isTrustedProtectedApiDestination(
          `${origin}/api/v1/auctions`,
          invalidBase,
        ),
      ).toBe(false);
    });
  }

  it('accepts a configured trailing slash', () => {
    expect(
      isTrustedProtectedApiDestination(
        `${origin}/api/v1/auctions`,
        `${base}/`,
      ),
    ).toBe(true);
  });

  it('supports a configured HTTPS backend', () => {
    expect(
      isTrustedProtectedApiDestination(
        'https://api.example.invalid/api/v1/players',
        'https://api.example.invalid/api/v1/auth',
      ),
    ).toBe(true);
  });

  it('rejects localhost under production configuration', () => {
    expect(
      isTrustedProtectedApiDestination(
        `${origin}/api/v1/auctions`,
        'https://api.example.invalid/api/v1/auth',
      ),
    ).toBe(false);
  });

  it('rejects an external destination despite matching path', () => {
    expect(
      isTrustedProtectedApiDestination(
        'https://external.example.invalid/api/v1/players',
        'https://api.example.invalid/api/v1/auth',
      ),
    ).toBe(false);
  });
});

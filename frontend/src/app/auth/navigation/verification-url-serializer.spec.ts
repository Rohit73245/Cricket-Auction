import { TestBed } from '@angular/core/testing';

import {
  DefaultUrlSerializer,
  UrlSerializer,
} from '@angular/router';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  VerificationUrlSerializer,
} from './verification-url-serializer';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);

describe('VerificationUrlSerializer', () => {
  let serializer: UrlSerializer;
  let discard: ReturnType<typeof vi.fn>;

  const standard = new DefaultUrlSerializer();

  beforeEach(() => {
    discard = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        {
          provide: VERIFICATION_TOKEN_HANDOFF,
          useValue: { discard },
        },
        {
          provide: UrlSerializer,
          useClass: VerificationUrlSerializer,
        },
      ],
    });

    serializer = TestBed.inject(UrlSerializer);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('preserves the clean initial verification route', () => {
    const tree = serializer.parse(ROUTE);

    expect(serializer.serialize(tree)).toBe(ROUTE);
    expect(discard).not.toHaveBeenCalled();
  });

  it.each([
    ROUTE + '#token=' + TOKEN,
    ROUTE + '#token=%',
    ROUTE + '#token=%ZZ',
    ROUTE + '#',
    ROUTE + '?token=' + TOKEN,
    ROUTE + '?token=%',
    ROUTE + '?',
    ROUTE + '?extra=1#token=' + TOKEN,
    ROUTE + ';token=' + TOKEN,
    ROUTE + '/extra#token=' + TOKEN,
    '/auth/verify%2Demail#token=' + TOKEN,
    '/%61uth/verify-email?token=' + TOKEN,
    '/auth;extra=1/verify-email',
  ])('sanitizes unsafe verification input %#', url => {
    const tree = serializer.parse(url);

    expect(discard).toHaveBeenCalled();
    expect(tree.fragment).toBeNull();
    expect(tree.queryParams).toEqual({});
    expect(serializer.serialize(tree)).toBe(ROUTE);
  });

  it.each([
    ROUTE + '#token=' + TOKEN,
    ROUTE + '?token=' + TOKEN,
    ROUTE + ';token=' + TOKEN,
    '/auth;extra=1/verify-email',
  ])('sanitizes serialized verification trees %#', url => {
    const tree = standard.parse(url);

    expect(serializer.serialize(tree)).toBe(ROUTE);
    expect(discard).toHaveBeenCalled();
  });

  it.each([
    '/',
    '/login',
    '/login?returnUrl=%2Fplayer-stats',
    '/register',
    '/player-stats?role=BAT#results',
    '/auctions/example/league',
    '/auth/resend-verification',
    '/auth/verify-email-other#section',
  ])('preserves unrelated route behavior %#', url => {
    const expected = standard.serialize(
      standard.parse(url),
    );

    const actual = serializer.serialize(
      serializer.parse(url),
    );

    expect(actual).toBe(expected);
    expect(discard).not.toHaveBeenCalled();
  });

  it.each([
    '/auth/reset-password#token=' + TOKEN,
    '/auth/reset-password?token=' + TOKEN,
    '/auth/%72eset-password#token=' + TOKEN,
    '/auth/reset-password;token=' + TOKEN,
  ])('sanitizes unsafe password recovery input %#', url => {
    const expected = '/auth/reset-password';

    const actual = serializer.serialize(
      serializer.parse(url),
    );

    expect(actual).toBe(expected);
    expect(discard).toHaveBeenCalled();
  });

  it('never returns a credential in serialized verification URLs', () => {
    const tree = serializer.parse(
      ROUTE + '#token=' + TOKEN,
    );

    expect(serializer.serialize(tree))
      .not.toContain(TOKEN);

    expect(tree.fragment).toBeNull();
    expect(tree.queryParams).toEqual({});

    const primary = tree.root.children['primary'];

    expect(primary.segments.map(segment => ({
      path: segment.path,
      parameters: segment.parameters,
    }))).toEqual([
      { path: 'auth', parameters: {} },
      { path: 'verify-email', parameters: {} },
    ]);

    expect(Object.keys(primary.children)).toEqual([]);
    expect(Object.keys(tree.root.children)).toEqual([
      'primary',
    ]);

    const visited = new WeakSet<object>();

    const inspected = JSON.stringify(
      tree,
      (_key, value: unknown) => {
        if (typeof value === 'object' && value !== null) {
          if (visited.has(value)) {
            return undefined;
          }

          visited.add(value);
        }

        return value;
      },
    );

    expect(inspected).not.toContain(TOKEN);
  });
});

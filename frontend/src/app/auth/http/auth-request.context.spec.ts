import {
  HttpContext,
  HttpContextToken,
  HttpRequest,
} from '@angular/common/http';

import {
  AUTH_REQUIRED,
  authenticatedRequestContext,
} from './auth-request.context';

describe('Authentication request context', () => {
  it('does not require authentication by default', () => {
    expect(
      new HttpContext().get(AUTH_REQUIRED),
    ).toBe(false);
  });

  it('explicitly enables authentication', () => {
    expect(
      authenticatedRequestContext()
        .get(AUTH_REQUIRED),
    ).toBe(true);
  });

  it('creates independent contexts', () => {
    const first = authenticatedRequestContext();
    const second = authenticatedRequestContext();

    expect(first).not.toBe(second);

    first.set(AUTH_REQUIRED, false);

    expect(first.get(AUTH_REQUIRED)).toBe(false);
    expect(second.get(AUTH_REQUIRED)).toBe(true);
  });

  it('does not change unrelated public contexts', () => {
    const publicContext = new HttpContext();

    authenticatedRequestContext();

    expect(
      publicContext.get(AUTH_REQUIRED),
    ).toBe(false);
  });

  it('supports explicit request authentication', () => {
    const request = new HttpRequest(
      'GET',
      'https://api.example.invalid/api/v1/auctions',
      {
        context: authenticatedRequestContext(),
      },
    );

    expect(
      request.context.get(AUTH_REQUIRED),
    ).toBe(true);
  });

  it('keeps ordinary requests public by default', () => {
    const request = new HttpRequest(
      'GET',
      'https://api.example.invalid/api/v1/auctions',
    );

    expect(
      request.context.get(AUTH_REQUIRED),
    ).toBe(false);
  });

  it('preserves authentication context when cloning', () => {
    const request = new HttpRequest(
      'GET',
      'https://api.example.invalid/api/v1/auctions',
      {
        context: authenticatedRequestContext(),
      },
    );

    const cloned = request.clone({
      setHeaders: {
        'X-Test': 'fixture',
      },
    });

    expect(
      cloned.context.get(AUTH_REQUIRED),
    ).toBe(true);
  });

  it('supports unrelated context tokens', () => {
    const otherToken =
      new HttpContextToken<string>(() => 'default');

    const context =
      authenticatedRequestContext();

    context.set(otherToken, 'fixture');

    expect(context.get(otherToken)).toBe('fixture');
    expect(context.get(AUTH_REQUIRED)).toBe(true);
  });

  it('supports explicit authentication opt-out', () => {
    const context =
      authenticatedRequestContext();

    context.set(AUTH_REQUIRED, false);

    expect(context.get(AUTH_REQUIRED)).toBe(false);
  });

  it('does not add credentials or headers itself', () => {
    const request = new HttpRequest(
      'GET',
      'https://api.example.invalid/api/v1/auctions',
      {
        context: authenticatedRequestContext(),
      },
    );

    expect(
      request.headers.has('Authorization'),
    ).toBe(false);

    expect(request.withCredentials).toBe(false);
  });
});

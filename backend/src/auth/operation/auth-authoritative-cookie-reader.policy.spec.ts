import { describe, expect, it, vi } from 'vitest';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  readAuthoritativeRefreshCookie,
  type AuthoritativeRefreshCookieReader,
} from './auth-authoritative-cookie-reader.policy.js';

const credentials = new BrowserContextCredentialService();

describe('authoritative refresh cookie reader', () => {
  it('returns the exact server-selected slot', () => {
    const generated = credentials.generate();
    const reader = vi.fn(() => generated.credential);

    expect(
      readAuthoritativeRefreshCookie(
        reader, generated.cookieSlot,
      ),
    ).toEqual({
      refreshToken: generated.credential,
      refreshCookieSlot: generated.cookieSlot,
    });

    expect(reader).toHaveBeenCalledExactlyOnceWith(
      generated.cookieSlot,
    );
  });

  it('represents verified absence explicitly', () => {
    expect(
      readAuthoritativeRefreshCookie(
        () => null,
        credentials.generate().cookieSlot,
      ),
    ).toEqual({
      refreshToken: null,
      refreshCookieSlot: null,
    });
  });

  it.each([
    null, undefined, '', 'invalid', 123, 'A'.repeat(64),
  ])('rejects invalid authoritative slot %s', slot => {
    const reader = vi.fn(() => null);

    expect(() =>
      readAuthoritativeRefreshCookie(reader, slot),
    ).toThrow();

    expect(reader).not.toHaveBeenCalled();
  });

  it.each([
    undefined, false, 123, {}, [],
  ])('rejects invalid reader result %s', value => {
    const reader = (
      (() => value) as unknown
    ) as AuthoritativeRefreshCookieReader;

    expect(() =>
      readAuthoritativeRefreshCookie(
        reader, credentials.generate().cookieSlot,
      ),
    ).toThrow();
  });
});

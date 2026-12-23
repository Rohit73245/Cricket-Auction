import { UnauthorizedException } from '@nestjs/common';

import {
  isRefreshCookieSlot,
} from '../session/coordinated-refresh-binding.policy.js';

export type AuthoritativeRefreshCookieReader =
  (cookieSlot: string) => string | null;

export function readAuthoritativeRefreshCookie(
  reader: AuthoritativeRefreshCookieReader,
  cookieSlot: unknown,
): Readonly<{
  refreshToken: string | null;
  refreshCookieSlot: string | null;
}> {
  if (
    typeof reader !== 'function' ||
    !isRefreshCookieSlot(cookieSlot)
  ) {
    throw new UnauthorizedException(
      'Invalid authentication credential cookie.',
    );
  }

  const credential = reader(cookieSlot);

  if (
    credential !== null &&
    typeof credential !== 'string'
  ) {
    throw new UnauthorizedException(
      'Invalid authentication credential cookie.',
    );
  }

  return Object.freeze({
    refreshToken: credential,
    refreshCookieSlot:
      credential === null ? null : cookieSlot,
  });
}

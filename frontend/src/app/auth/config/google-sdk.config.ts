import { InjectionToken } from '@angular/core';

export const GOOGLE_IDENTITY_SCRIPT_URL =
  'https://accounts.google.com/gsi/client';

export const GOOGLE_CLIENT_ID =
  new InjectionToken<string>('GOOGLE_CLIENT_ID', {
    providedIn: 'root',
    factory: () => '',
  });

export function isValidGoogleClientId(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    value === value.trim() &&
    /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$(?![\s\S])/.test(
      value,
    )
  );
}

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Legacy Google enrollment SQL isolation', () => {
  const source = readFileSync(
    new URL(
      './google-enrollment-completion.service.ts',
      import.meta.url,
    ),
    'utf8',
  );

  it('excludes coordinated enrollments from the locked lookup', () => {
    const lookup = source.match(
      /FROM "AuthGoogleEnrollment"[\s\S]*?FOR UPDATE/,
    );

    expect(lookup).not.toBeNull();
    expect(lookup?.[0]).toContain(
      'AND "operationId" IS NULL',
    );
  });

  it('excludes coordinated enrollments from consumption', () => {
    const mutation = source.match(
      /UPDATE "AuthGoogleEnrollment" AS enrollment[\s\S]*?`/,
    );

    expect(mutation).not.toBeNull();
    expect(mutation?.[0]).toContain(
      'AND enrollment."operationId" IS NULL',
    );
  });
});

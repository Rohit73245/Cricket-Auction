import { describe, expect, it } from 'vitest';

import {
  acceptGoogleEnrollmentSuccessorMetadata,
} from './browser-metadata-transition.policy';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const ID = '18000000-0000-4000-8000-000000000001';
const SUCCESSOR = '18000000-0000-4000-8000-000000000002';

const ORIGINAL = parseBrowserCoordinationMetadata({
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-14T00:00:00.000Z',
  },
  operation: {
    id: ID,
    kind: 'GOOGLE_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: {
    slot: 'd'.repeat(64),
    generation: '7',
    expiresAt: '2027-01-14T00:00:00.000Z',
  },
});

const RESPONSE = {
  operationId: SUCCESSOR,
  operationSlot: 'c'.repeat(64),
  operationExpiresAt: '2026-12-16T00:01:00.000Z',
  enrollmentSlot: 'e'.repeat(64),
  enrollmentExpiresAt: '2026-12-15T00:06:00.000Z',
};

describe('Google enrollment successor transition', () => {
  it('adopts only the successor operation metadata', () => {
    const result =
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, ID, RESPONSE,
      );

    expect(result.operation).toEqual({
      id: SUCCESSOR,
      kind: 'GOOGLE_ENROLLMENT',
      slot: RESPONSE.operationSlot,
      expiresAt: RESPONSE.operationExpiresAt,
    });

    expect(result.context).toEqual(ORIGINAL.context);
    expect(result.refresh).toEqual(ORIGINAL.refresh);
    expect(result.preparation).toBeNull();
    expect(ORIGINAL.operation?.id).toBe(ID);
  });

  it('never persists enrollment credentials or slot', () => {
    const response = {
      ...RESPONSE,
      token: 'secret-enrollment-token',
      fullName: 'Example User',
    };

    const result =
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, ID, response,
      );

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(response.token);
    expect(serialized).not.toContain(response.fullName);
    expect(serialized).not.toContain(response.enrollmentSlot);
  });

  it('rejects an unrelated predecessor identifier', () => {
    expect(() =>
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, SUCCESSOR, RESPONSE,
      ),
    ).toThrow();
  });

  it('rejects reuse of the predecessor identifier', () => {
    expect(() =>
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, ID, {
          ...RESPONSE,
          operationId: ID,
        },
      ),
    ).toThrow();
  });

  it('rejects missing predecessor metadata', () => {
    expect(() =>
      acceptGoogleEnrollmentSuccessorMetadata(
        { ...ORIGINAL, operation: null },
        ID, RESPONSE,
      ),
    ).toThrow();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('rejects predecessor kind %s', kind => {
    const original = parseBrowserCoordinationMetadata({
      ...ORIGINAL,
      operation: {
        ...ORIGINAL.operation,
        kind,
      },
    });

    expect(() =>
      acceptGoogleEnrollmentSuccessorMetadata(
        original, ID, RESPONSE,
      ),
    ).toThrow();
  });

  it.each(['a', 'b', 'd', 'e'])(
    'rejects successor slot collision with %s',
    character => {
      expect(() =>
        acceptGoogleEnrollmentSuccessorMetadata(
          ORIGINAL, ID, {
            ...RESPONSE,
            operationSlot: character.repeat(64),
          },
        ),
      ).toThrow();
    },
  );

  it.each(['a', 'b', 'c', 'd'])(
    'rejects enrollment slot collision with %s',
    character => {
      expect(() =>
        acceptGoogleEnrollmentSuccessorMetadata(
          ORIGINAL, ID, {
            ...RESPONSE,
            enrollmentSlot: character.repeat(64),
          },
        ),
      ).toThrow();
    },
  );

  it.each([
    '',
    'invalid',
    'A'.repeat(64),
    'e'.repeat(63),
    'e'.repeat(64) + '\\n',
  ])('rejects malformed enrollment slot', enrollmentSlot => {
    expect(() =>
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, ID, {
          ...RESPONSE,
          enrollmentSlot,
        },
      ),
    ).toThrow();
  });

  it.each([
    'invalid',
    '2026-12-15T00:06:00Z',
    '2026-12-17T00:00:00.000Z',
  ])('rejects invalid enrollment expiry %s',
    enrollmentExpiresAt => {
      expect(() =>
        acceptGoogleEnrollmentSuccessorMetadata(
          ORIGINAL, ID, {
            ...RESPONSE,
            enrollmentExpiresAt,
          },
        ),
      ).toThrow();
    },
  );

  it('returns immutable validated metadata', () => {
    const result =
      acceptGoogleEnrollmentSuccessorMetadata(
        ORIGINAL, ID, RESPONSE,
      );

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.operation)).toBe(true);
  });
});

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  OPERATION_STATUSES,
  OPERATION_KINDS,
  isOperationStatus,
  isOperationKind,
  isTerminalOperation,
  isUnresolvedOperation,
  isOperationTransitionAllowed,
  isValidContextRevision,
  matchesContextRevision,
  nextContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

describe('Authentication operation lifecycle', () => {
  const terminal = [
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERED',
    'HANDED_OFF',
  ];

  const transitions = new Set([
    'PREPARED:PROCESSING',
    'PREPARED:CANCELLED',
    'PREPARED:FAILED',
    'PREPARED:RECOVERY_REQUIRED',
    'PROCESSING:ACCOUNT_COMMITTED',
    'PROCESSING:HANDED_OFF',
    'PROCESSING:COMMITTED',
    'PROCESSING:FAILED',
    'PROCESSING:RECOVERY_REQUIRED',
    'ACCOUNT_COMMITTED:COMMITTED',
    'ACCOUNT_COMMITTED:RECOVERY_REQUIRED',
    'COMMITTED:ACKNOWLEDGED',
    'COMMITTED:RECOVERY_REQUIRED',
    'RECOVERY_REQUIRED:RECOVERED',
  ]);

  const matrix = OPERATION_KINDS.flatMap(
    (kind) => OPERATION_STATUSES.flatMap(
      (from) => OPERATION_STATUSES.map(
        (to) => ({ kind, from, to }),
      ),
    ),
  );

  it.each(matrix)(
    '$kind: $from -> $to',
    ({ kind, from, to }) => {
      const accountStage =
        from === 'ACCOUNT_COMMITTED' ||
        to === 'ACCOUNT_COMMITTED';

      const expected =
        transitions.has(`${from}:${to}`) &&
        (
          to !== 'HANDED_OFF' ||
          kind === 'GOOGLE_LOGIN'
        ) &&
        (
          !accountStage ||
          kind === 'GOOGLE_ENROLLMENT'
        );

      expect(
        isOperationTransitionAllowed(
          kind,
          from,
          to,
        ),
      ).toBe(expected);
    },
  );

  it.each(OPERATION_STATUSES)(
    'classifies operation status %s',
    (status) => {
      expect(isOperationStatus(status)).toBe(true);

      expect(
        isTerminalOperation(status),
      ).toBe(terminal.includes(status));

      expect(
        isUnresolvedOperation(status),
      ).toBe(!terminal.includes(status));
    },
  );

  it.each(OPERATION_KINDS)(
    'recognizes operation kind %s',
    (kind) => {
      expect(isOperationKind(kind)).toBe(true);
    },
  );

  it.each([
    null,
    undefined,
    '',
    'UNKNOWN',
    'constructor',
    '__proto__',
    123,
    {},
  ])('rejects invalid policy input %j', (value) => {
    expect(isOperationStatus(value)).toBe(false);
    expect(isOperationKind(value)).toBe(false);

    expect(
      isTerminalOperation(value),
    ).toBe(false);

    expect(
      isUnresolvedOperation(value),
    ).toBe(false);

    expect(
      isOperationTransitionAllowed(
        value,
        'PREPARED',
        'PROCESSING',
      ),
    ).toBe(false);

    expect(
      isOperationTransitionAllowed(
        'EMAIL_LOGIN',
        value,
        'PROCESSING',
      ),
    ).toBe(false);

    expect(
      isOperationTransitionAllowed(
        'EMAIL_LOGIN',
        'PREPARED',
        value,
      ),
    ).toBe(false);
  });
});

describe('Authentication revision fencing', () => {
  const maximum = 9223372036854775807n;

  it.each([0n, 1n, maximum])(
    'accepts valid revision %s',
    (value) => {
      expect(
        isValidContextRevision(value),
      ).toBe(true);

      expect(
        matchesContextRevision(value, value),
      ).toBe(true);
    },
  );

  it.each([
    -1n,
    maximum + 1n,
    0,
    1,
    '0',
    '1',
    null,
    undefined,
    {},
    NaN,
  ])('rejects invalid revision %s', (value) => {
    expect(
      isValidContextRevision(value),
    ).toBe(false);

    expect(
      matchesContextRevision(value, value),
    ).toBe(false);

    expect(
      () => nextContextRevision(value),
    ).toThrow(RangeError);
  });

  it('rejects stale expected revisions', () => {
    expect(
      matchesContextRevision(1n, 2n),
    ).toBe(false);
  });

  it('rejects future expected revisions', () => {
    expect(
      matchesContextRevision(3n, 2n),
    ).toBe(false);
  });

  it('increments revisions without number conversion', () => {
    expect(nextContextRevision(0n)).toBe(1n);

    expect(
      nextContextRevision(9007199254740993n),
    ).toBe(9007199254740994n);
  });

  it('allows the final valid increment', () => {
    expect(
      nextContextRevision(maximum - 1n),
    ).toBe(maximum);
  });

  it('rejects database bigint overflow', () => {
    expect(
      () => nextContextRevision(maximum),
    ).toThrow(RangeError);
  });
});

describe('Operation recovery credential lifetime', () => {
  const created = new Date(
    '2026-12-14T00:00:00.000Z',
  );

  const expires = new Date(
    created.getTime() + 86400000,
  );

  it('accepts the creation boundary', () => {
    expect(
      isRecoveryCredentialWithinLifetime(
        created,
        expires,
        created,
      ),
    ).toBe(true);
  });

  it('accepts one millisecond before expiry', () => {
    expect(
      isRecoveryCredentialWithinLifetime(
        created,
        expires,
        new Date(expires.getTime() - 1),
      ),
    ).toBe(true);
  });

  it.each([-1, 86400000, 86400001])(
    'rejects time outside lifetime: %s',
    (offset) => {
      expect(
        isRecoveryCredentialWithinLifetime(
          created,
          expires,
          new Date(created.getTime() + offset),
        ),
      ).toBe(false);
    },
  );

  it.each([
    -1,
    0,
    3600000,
    86399999,
    86400001,
  ])('rejects incorrect recovery lifetime %s', (duration) => {
    expect(
      isRecoveryCredentialWithinLifetime(
        created,
        new Date(created.getTime() + duration),
        created,
      ),
    ).toBe(false);
  });

  it.each([
    null,
    undefined,
    '2026-12-14',
    0,
    new Date(NaN),
  ])('rejects invalid timestamps %s', (value) => {
    expect(
      isRecoveryCredentialWithinLifetime(
        value,
        expires,
        created,
      ),
    ).toBe(false);

    expect(
      isRecoveryCredentialWithinLifetime(
        created,
        value,
        created,
      ),
    ).toBe(false);

    expect(
      isRecoveryCredentialWithinLifetime(
        created,
        expires,
        value,
      ),
    ).toBe(false);
  });
});

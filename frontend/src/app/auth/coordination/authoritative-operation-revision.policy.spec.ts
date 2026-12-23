import { describe, expect, it } from 'vitest';

import {
  hasAuthoritativeRecoveryRevision as validateRecovery,
  hasAuthoritativeStatusRevision as validateStatus,
} from './authoritative-operation-revision.policy';

describe('authoritative operation recovery revision', () => {
  it.each([
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '11', '10', '11'],
    ['GOOGLE_LOGIN', 'SESSION_COMMITTED', '10', '10', '11'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '10', '10', '10'],
    ['GOOGLE_ENROLLMENT', 'SESSION_COMMITTED', '10', '10', '11'],
    ['SESSION_REFRESH', 'SESSION_COMMITTED', '10', '10', '11'],
    ['SESSION_RESTORE', 'SESSION_COMMITTED', '11', '10', '11'],
    ['SESSION_REFRESH', 'REPLAY_REVOKED', '10', '10', '11'],
    ['SESSION_RESTORE', 'REPLAY_REVOKED', '11', '10', '11'],
    ['SESSION_REFRESH', 'RECOVERED', '10', '10', '11'],
    ['SESSION_RESTORE', 'RECOVERED', '11', '10', '11'],
    ['EMAIL_LOGIN', 'RECOVERED', '10', '10', '12'],
    ['EMAIL_LOGIN', 'RECOVERED', '11', '10', '12'],
    ['GOOGLE_LOGIN', 'RECOVERED', '10', '10', '12'],
    ['GOOGLE_ENROLLMENT', 'RECOVERED', '11', '10', '12'],
    ['SESSION_REFRESH', 'RECOVERED', '11', '10', '12'],
    ['SESSION_RESTORE', 'RECOVERED', '10', '10', '12'],
  ])('accepts valid evidence: %s %s %s %s %s',
    (kind, outcome, persisted, original, current) => {
      expect(validateRecovery(
        kind, outcome, persisted, original, current,
      )).toBe(true);
    },
  );

  it.each([
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '12'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '12', '10', '11'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '9', '10', '11'],
    ['EMAIL_LOGIN', 'ACCOUNT_COMMITTED', '10', '10', '10'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '10', '10', '11'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '11', '10', '11'],
    ['EMAIL_LOGIN', 'REPLAY_REVOKED', '10', '10', '11'],
    ['GOOGLE_LOGIN', 'REPLAY_REVOKED', '10', '10', '11'],
    ['SESSION_REFRESH', 'REPLAY_REVOKED', '10', '10', '12'],
    ['SESSION_RESTORE', 'REPLAY_REVOKED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'RECOVERED', '10', '10', '11'],
    ['GOOGLE_LOGIN', 'RECOVERED', '10', '10', '13'],
    ['SESSION_REFRESH', 'RECOVERED', '10', '10', '10'],
    ['SESSION_RESTORE', 'RECOVERED', '10', '10', '13'],
    ['EMAIL_LOGIN', 'RECOVERED', '12', '10', '12'],
    ['GOOGLE_CHALLENGE', 'SESSION_COMMITTED', '10', '10', '11'],
    ['PASSWORD_RESET', 'SESSION_COMMITTED', '10', '10', '11'],
    ['UNKNOWN', 'SESSION_COMMITTED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'PENDING', '10', '10', '10'],
    ['EMAIL_LOGIN', 'FAILED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'ACKNOWLEDGED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'HANDED_OFF', '10', '10', '10'],
    ['EMAIL_LOGIN', 'SUPERSEDED', '10', '10', '12'],
  ])('rejects invalid evidence: %s %s %s %s %s',
    (kind, outcome, persisted, original, current) => {
      expect(validateRecovery(
        kind, outcome, persisted, original, current,
      )).toBe(false);
    },
  );

  it.each([
    null, undefined, 10, 10n, '', '0', '-1',
    '010', '+10', ' 10', '10 ', '1e1', '10.0',
    '9223372036854775808',
    '999999999999999999999999999',
    {}, [],
  ])('rejects malformed revision evidence: %s', value => {
    expect(validateRecovery(
      'EMAIL_LOGIN', 'SESSION_COMMITTED',
      value, '10', '11',
    )).toBe(false);

    expect(validateRecovery(
      'EMAIL_LOGIN', 'SESSION_COMMITTED',
      '10', value, '11',
    )).toBe(false);

    expect(validateRecovery(
      'EMAIL_LOGIN', 'SESSION_COMMITTED',
      '10', '10', value,
    )).toBe(false);
  });

  it('preserves bigint precision at the upper boundary', () => {
    expect(validateRecovery(
      'SESSION_REFRESH', 'SESSION_COMMITTED',
      '9223372036854775806',
      '9223372036854775806',
      '9223372036854775807',
    )).toBe(true);
  });
});

describe('authoritative operation status revision', () => {
  it.each([
    ['EMAIL_LOGIN', 'PENDING', '10', '10', '10'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '11'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '10', '10', '10'],
    ['GOOGLE_LOGIN', 'HANDED_OFF', '10', '10', '10'],
    ['SESSION_REFRESH', 'REPLAY_REVOKED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'ACKNOWLEDGED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'RECOVERED', '11', '10', '12'],
    ['SESSION_RESTORE', 'RECOVERED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'SUPERSEDED', '10', '10', '11'],
  ])('accepts valid status evidence: %s %s %s %s %s',
    (kind, outcome, persisted, original, current) => {
      expect(validateStatus(
        kind, outcome, persisted, original, current,
      )).toBe(true);
    },
  );

  it.each([
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'SESSION_COMMITTED', '10', '10', '12'],
    ['GOOGLE_ENROLLMENT', 'ACCOUNT_COMMITTED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'ACCOUNT_COMMITTED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'HANDED_OFF', '10', '10', '10'],
    ['EMAIL_LOGIN', 'REPLAY_REVOKED', '10', '10', '11'],
    ['GOOGLE_CHALLENGE', 'ACKNOWLEDGED', '10', '10', '11'],
    ['EMAIL_LOGIN', 'RECOVERED', '10', '10', '11'],
    ['SESSION_REFRESH', 'RECOVERED', '10', '10', '13'],
    ['EMAIL_LOGIN', 'SUPERSEDED', '10', '10', '10'],
    ['EMAIL_LOGIN', 'PENDING', '11', '10', '10'],
    ['EMAIL_LOGIN', 'FAILED', '10', '10', '11'],
  ])('rejects invalid status evidence: %s %s %s %s %s',
    (kind, outcome, persisted, original, current) => {
      expect(validateStatus(
        kind, outcome, persisted, original, current,
      )).toBe(false);
    },
  );
});

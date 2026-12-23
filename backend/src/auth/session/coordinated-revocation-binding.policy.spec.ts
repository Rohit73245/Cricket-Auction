import { describe, expect, it } from 'vitest';

import { matchesLockedRevocationBinding } from './coordinated-revocation-binding.policy.js';

const USER = '10000000-0000-4000-8000-000000000001';
const SESSION = '20000000-0000-4000-8000-000000000002';
const CONTEXT = '30000000-0000-4000-8000-000000000003';
const OTHER = '40000000-0000-4000-8000-000000000004';

const identity = Object.freeze({
  userId: USER,
  sessionId: SESSION,
});

const context = Object.freeze({
  id: CONTEXT,
  revision: 7n,
});

const session = Object.freeze({
  id: SESSION,
  userId: USER,
  browserContextId: CONTEXT,
  isContextAuthoritative: true,
});

describe('coordinated revocation identity binding', () => {
  it('accepts the exact authoritative identity and revision', () => {
    expect(matchesLockedRevocationBinding(identity, context, session, 7n)).toBe(
      true,
    );
  });

  it.each([
    { userId: OTHER },
    { sessionId: OTHER },
    { userId: '' },
    { sessionId: 'invalid' },
  ])('rejects mismatched or malformed identity: %o', (patch) => {
    expect(
      matchesLockedRevocationBinding(
        { ...identity, ...patch },
        context,
        session,
        7n,
      ),
    ).toBe(false);
  });

  it.each([
    { id: OTHER },
    { userId: OTHER },
    { browserContextId: OTHER },
    { browserContextId: null },
    { isContextAuthoritative: false },
    { id: '' },
    { userId: 'invalid' },
  ])('rejects unrelated or nonauthoritative session: %o', (patch) => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        context,
        { ...session, ...patch },
        7n,
      ),
    ).toBe(false);
  });

  it.each([6n, 8n, -1n, 9223372036854775808n])(
    'rejects invalid or mismatched expected revision %s',
    (revision) => {
      expect(
        matchesLockedRevocationBinding(identity, context, session, revision),
      ).toBe(false);
    },
  );

  it.each([-1n, 9223372036854775808n])(
    'rejects invalid persisted revision %s',
    (revision) => {
      expect(
        matchesLockedRevocationBinding(
          identity,
          { ...context, revision },
          session,
          revision,
        ),
      ).toBe(false);
    },
  );

  it('rejects an unrelated locked context', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        { ...context, id: OTHER },
        session,
        7n,
      ),
    ).toBe(false);
  });

  it('rejects malformed context identity', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        { ...context, id: '' },
        session,
        7n,
      ),
    ).toBe(false);
  });

  it('rejects a numeric revision at runtime', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        context,
        session,
        7 as unknown as bigint,
      ),
    ).toBe(false);
  });

  it('rejects a string revision at runtime', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        context,
        session,
        '7' as unknown as bigint,
      ),
    ).toBe(false);
  });

  it('rejects missing identity evidence', () => {
    expect(
      matchesLockedRevocationBinding(
        null as unknown as typeof identity,
        context,
        session,
        7n,
      ),
    ).toBe(false);
  });

  it('rejects missing locked context', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        null as unknown as typeof context,
        session,
        7n,
      ),
    ).toBe(false);
  });

  it('rejects missing locked session', () => {
    expect(
      matchesLockedRevocationBinding(
        identity,
        context,
        null as unknown as typeof session,
        7n,
      ),
    ).toBe(false);
  });

  it('does not mutate supplied evidence', () => {
    expect(matchesLockedRevocationBinding(identity, context, session, 7n)).toBe(
      true,
    );

    expect(identity).toEqual({
      userId: USER,
      sessionId: SESSION,
    });

    expect(context).toEqual({
      id: CONTEXT,
      revision: 7n,
    });

    expect(session).toEqual({
      id: SESSION,
      userId: USER,
      browserContextId: CONTEXT,
      isContextAuthoritative: true,
    });
  });
});

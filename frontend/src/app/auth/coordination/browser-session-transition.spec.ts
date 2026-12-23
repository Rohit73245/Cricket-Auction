import { describe, expect, it } from 'vitest';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptCommittedSessionMetadata,
  acceptAcknowledgedSessionMetadata,
  BrowserMetadataTransitionError,
} from './browser-metadata-transition.policy';

const ID = '18000000-0000-4000-8000-000000000001';

const CREATED = '2026-12-15T00:00:00.000Z';
const EXPIRES = '2027-01-14T00:00:00.000Z';

const RAW = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  operation: {
    id: ID,
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: null,
};

const SESSION = {
  sessionCreatedAt: CREATED,
  sessionExpiresAt: EXPIRES,
  refreshCookieSlot: 'c'.repeat(64),
  refreshGeneration: '0',
  contextRevision: '3',
};

const ACK = {
  operationId: ID,
  acknowledged: true,
  outcome: 'SESSION',
  verifiedOutcome: 'ACKNOWLEDGED',
  contextRevision: '3',
};

function original(kind = 'EMAIL_LOGIN') {
  return parseBrowserCoordinationMetadata({
    ...RAW,
    operation: {
      ...RAW.operation,
      kind,
    },
  });
}

function rotation(kind = 'SESSION_REFRESH') {
  return parseBrowserCoordinationMetadata({
    ...RAW,
    context: {
      ...RAW.context,
      expiresAt: EXPIRES,
    },
    operation: {
      ...RAW.operation,
      kind,
    },
    refresh: {
      slot: 'd'.repeat(64),
      generation: '7',
      expiresAt: EXPIRES,
    },
  });
}

describe('committed session metadata', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
  ])('accepts new session for %s', kind => {
    const before = original(kind);

    const result = acceptCommittedSessionMetadata(
      before, ID, SESSION,
    );

    expect(result.context.revision).toBe('3');
    expect(result.context.expiresAt).toBe(EXPIRES);
    expect(result.context.slot).toBe(RAW.context.slot);

    expect(result.refresh).toEqual({
      slot: SESSION.refreshCookieSlot,
      generation: '0',
      expiresAt: EXPIRES,
    });

    expect(result.operation).toEqual(before.operation);
    expect(before.refresh).toBeNull();
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.refresh)).toBe(true);
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('accepts exact rotation for %s', kind => {
    const before = rotation(kind);

    const result = acceptCommittedSessionMetadata(
      before,
      ID,
      {
        ...SESSION,
        refreshGeneration: '8',
      },
    );

    expect(result.refresh?.generation).toBe('8');
    expect(result.refresh?.expiresAt).toBe(EXPIRES);
    expect(result.operation).toEqual(before.operation);
  });

  it.each(['0', '1', '2', '4', '03', '-1'])(
    'rejects incorrect context revision %s',
    contextRevision => {
      expect(() => acceptCommittedSessionMetadata(
        original(),
        ID,
        { ...SESSION, contextRevision },
      )).toThrow();
    },
  );

  it.each(['1', '2', '7'])(
    'rejects nonzero initial generation %s',
    refreshGeneration => {
      expect(() => acceptCommittedSessionMetadata(
        original(),
        ID,
        { ...SESSION, refreshGeneration },
      )).toThrow(BrowserMetadataTransitionError);
    },
  );

  it.each(['0', '6', '7', '9'])(
    'rejects incorrect rotation generation %s',
    refreshGeneration => {
      expect(() => acceptCommittedSessionMetadata(
        rotation(),
        ID,
        { ...SESSION, refreshGeneration },
      )).toThrow(BrowserMetadataTransitionError);
    },
  );

  it('rejects rotation without previous refresh metadata', () => {
    expect(() => acceptCommittedSessionMetadata(
      original('SESSION_REFRESH'),
      ID,
      SESSION,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects refresh slot reuse', () => {
    expect(() => acceptCommittedSessionMetadata(
      rotation(),
      ID,
      {
        ...SESSION,
        refreshGeneration: '8',
        refreshCookieSlot: 'd'.repeat(64),
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it.each(['a', 'b'])(
    'rejects collision with another credential slot',
    character => {
      expect(() => acceptCommittedSessionMetadata(
        original(),
        ID,
        {
          ...SESSION,
          refreshCookieSlot: character.repeat(64),
        },
      )).toThrow();
    },
  );

  it('rejects extension of absolute rotation lifetime', () => {
    expect(() => acceptCommittedSessionMetadata(
      rotation(),
      ID,
      {
        ...SESSION,
        refreshGeneration: '8',
        sessionCreatedAt: '2026-12-16T00:00:00.000Z',
        sessionExpiresAt: '2027-01-15T00:00:00.000Z',
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects a session exceeding thirty days', () => {
    expect(() => acceptCommittedSessionMetadata(
      original(),
      ID,
      {
        ...SESSION,
        sessionExpiresAt: '2027-01-15T00:00:00.000Z',
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects noncanonical creation timestamp', () => {
    expect(() => acceptCommittedSessionMetadata(
      original(),
      ID,
      {
        ...SESSION,
        sessionCreatedAt: '2026-12-15T00:00:00Z',
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects unrelated operation identity', () => {
    expect(() => acceptCommittedSessionMetadata(
      original(),
      '18000000-0000-4000-8000-000000000002',
      SESSION,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects Google challenge session transition', () => {
    expect(() => acceptCommittedSessionMetadata(
      original('GOOGLE_CHALLENGE'),
      ID,
      SESSION,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('never copies credentials or account identity', () => {
    const response = {
      ...SESSION,
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      userId: 'private-user',
      sessionId: 'private-session',
    };

    const result = acceptCommittedSessionMetadata(
      original(), ID, response,
    );

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('secret-access-token');
    expect(serialized).not.toContain('secret-refresh-token');
    expect(serialized).not.toContain('private-user');
    expect(serialized).not.toContain('private-session');
  });
});

describe('acknowledged session metadata', () => {
  function fixture() {
    const before = original();

    const committed = acceptCommittedSessionMetadata(
      before, ID, SESSION,
    );

    return { before, committed };
  }

  it('clears only the acknowledged operation marker', () => {
    const { before, committed } = fixture();

    const result = acceptAcknowledgedSessionMetadata(
      before, committed, ACK,
    );

    expect(result).toEqual({
      ...committed,
      operation: null,
    });

    expect(result.refresh).toEqual(committed.refresh);
    expect(committed.operation?.id).toBe(ID);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'RECOVERED',
    'SUPERSEDED',
    'REPLAY_REVOKED',
  ])('rejects unverified outcome %s', verifiedOutcome => {
    const { before, committed } = fixture();

    expect(() => acceptAcknowledgedSessionMetadata(
      before,
      committed,
      { ...ACK, verifiedOutcome },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects revoked acknowledgement', () => {
    const { before, committed } = fixture();

    expect(() => acceptAcknowledgedSessionMetadata(
      before,
      committed,
      { ...ACK, outcome: 'REVOKED' },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects unconfirmed acknowledgement', () => {
    const { before, committed } = fixture();

    expect(() => acceptAcknowledgedSessionMetadata(
      before,
      committed,
      { ...ACK, acknowledged: false },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects substituted operation identity', () => {
    const { before, committed } = fixture();

    expect(() => acceptAcknowledgedSessionMetadata(
      before,
      committed,
      {
        ...ACK,
        operationId: '18000000-0000-4000-8000-000000000002',
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects incorrect acknowledged revision', () => {
    const { before, committed } = fixture();

    expect(() => acceptAcknowledgedSessionMetadata(
      before,
      committed,
      { ...ACK, contextRevision: '4' },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects substituted browser context', () => {
    const { before, committed } = fixture();

    const substituted = parseBrowserCoordinationMetadata({
      ...committed,
      context: {
        ...committed.context,
        slot: 'e'.repeat(64),
      },
    });

    expect(() => acceptAcknowledgedSessionMetadata(
      before, substituted, ACK,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects modified operation lifetime', () => {
    const { before, committed } = fixture();

    const substituted = parseBrowserCoordinationMetadata({
      ...committed,
      operation: {
        ...committed.operation,
        expiresAt: '2026-12-17T00:00:00.000Z',
      },
    });

    expect(() => acceptAcknowledgedSessionMetadata(
      before, substituted, ACK,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects missing refresh metadata', () => {
    const { before, committed } = fixture();

    const incomplete = parseBrowserCoordinationMetadata({
      ...committed,
      refresh: null,
    });

    expect(() => acceptAcknowledgedSessionMetadata(
      before, incomplete, ACK,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('finalizes a verified rotation candidate', () => {
    const before = rotation();

    const committed = acceptCommittedSessionMetadata(
      before,
      ID,
      { ...SESSION, refreshGeneration: '8' },
    );

    const result = acceptAcknowledgedSessionMetadata(
      before, committed, ACK,
    );

    expect(result.operation).toBeNull();
    expect(result.refresh?.generation).toBe('8');
    expect(result.refresh?.expiresAt).toBe(EXPIRES);
  });
});

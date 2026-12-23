import { describe, expect, it } from 'vitest';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptFailedEmailLoginMetadata,
  BrowserMetadataTransitionError,
} from './browser-metadata-transition.policy';

const NOW = Date.parse('2026-12-17T06:00:00.000Z');

const ID = '11111111-1111-4111-8111-111111111111';

const CONTEXT = {
  slot: 'a'.repeat(64),
  revision: '2',
  expiresAt: '2027-01-01T00:00:00.000Z',
};

const OPERATION = {
  id: ID,
  kind: 'EMAIL_LOGIN',
  slot: 'b'.repeat(64),
  expiresAt: '2026-12-18T00:00:00.000Z',
};

const REFRESH = {
  slot: 'c'.repeat(64),
  generation: '4',
  expiresAt: CONTEXT.expiresAt,
};

const EVIDENCE = Object.freeze({
  operationId: ID,
  outcome: 'FAILED',
  contextRevision: '2',
});

function fixture() {
  return parseBrowserCoordinationMetadata({
    version: 2,
    preparation: null,
    context: CONTEXT,
    operation: OPERATION,
    refresh: REFRESH,
  });
}

describe('failed email login metadata transition', () => {
  it('removes only the exact failed operation', () => {
    const original = fixture();

    const result = acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    );

    expect(result).toEqual({
      ...original,
      operation: null,
    });

    expect(original.operation).not.toBeNull();
    expect(result.context).toEqual(original.context);
    expect(result.refresh).toEqual(original.refresh);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.context)).toBe(true);
    expect(Object.isFrozen(result.refresh)).toBe(true);
  });

  it('preserves an empty refresh reference', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      refresh: null,
    });

    expect(acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toEqual({
      ...original,
      operation: null,
    });
  });

  it('preserves version one metadata', () => {
    const original = parseBrowserCoordinationMetadata({
      version: 1,
      context: CONTEXT,
      operation: OPERATION,
      refresh: REFRESH,
    });

    expect(acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toEqual({
      ...original,
      operation: null,
    });
  });

  it('does not discard an expired refresh reference', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      refresh: {
        ...REFRESH,
        expiresAt: '2026-12-16T00:00:00.000Z',
      },
    });

    expect(acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    ).refresh).toEqual(original.refresh);
  });

  it('rejects a different operation identity', () => {
    expect(() => acceptFailedEmailLoginMetadata(
      fixture(),
      {
        ...EVIDENCE,
        operationId: '22222222-2222-4222-8222-222222222222',
      },
      NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it.each([
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('rejects operation kind %s', kind => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      operation: {
        ...OPERATION,
        kind,
      },
    });

    expect(() => acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'ACCOUNT_COMMITTED',
    'ACKNOWLEDGED',
    'RECOVERED',
    'REPLAY_REVOKED',
    'HANDED_OFF',
    'SUPERSEDED',
    'CANCELLED',
    '',
  ])('rejects non-failure outcome %s', outcome => {
    expect(() => acceptFailedEmailLoginMetadata(
      fixture(),
      { ...EVIDENCE, outcome },
      NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it.each([
    '0',
    '1',
    '3',
    '02',
    '2 ',
    '',
    '9223372036854775808',
  ])('rejects mismatched revision %s', contextRevision => {
    expect(() => acceptFailedEmailLoginMetadata(
      fixture(),
      { ...EVIDENCE, contextRevision },
      NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects an unconfirmed context', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      context: {
        ...CONTEXT,
        revision: '0',
      },
    });

    expect(() => acceptFailedEmailLoginMetadata(
      original,
      { ...EVIDENCE, contextRevision: '0' },
      NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects a missing operation', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      operation: null,
    });

    expect(() => acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects an unresolved preparation marker', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      operation: null,
      preparation: {
        requestId: ID,
        kind: 'EMAIL_LOGIN',
        contextRevision: '2',
      },
    });

    expect(() => acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects an expired context', () => {
    const original = parseBrowserCoordinationMetadata({
      ...fixture(),
      context: {
        ...CONTEXT,
        expiresAt: new Date(NOW).toISOString(),
      },
    });

    expect(() => acceptFailedEmailLoginMetadata(
      original, EVIDENCE, NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects an expired operation', () => {
    expect(() => acceptFailedEmailLoginMetadata(
      fixture(),
      EVIDENCE,
      Date.parse(OPERATION.expiresAt),
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('accepts the last millisecond before operation expiry', () => {
    expect(acceptFailedEmailLoginMetadata(
      fixture(),
      EVIDENCE,
      Date.parse(OPERATION.expiresAt) - 1,
    ).operation).toBeNull();
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    -1,
    NOW + 0.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid clock %s', now => {
    expect(() => acceptFailedEmailLoginMetadata(
      fixture(), EVIDENCE, now,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('does not accept repeated local marker removal', () => {
    const finalized = acceptFailedEmailLoginMetadata(
      fixture(), EVIDENCE, NOW,
    );

    expect(() => acceptFailedEmailLoginMetadata(
      finalized, EVIDENCE, NOW,
    )).toThrow(BrowserMetadataTransitionError);
  });
});

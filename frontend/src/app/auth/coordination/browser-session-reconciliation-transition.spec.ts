import { describe, expect, it } from 'vitest';

import {
  acceptReconciledSessionMetadata,
  acceptCommittedSessionMetadata,
} from './browser-metadata-transition.policy';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const ID = '11111111-1111-4111-8111-111111111111';

const NOW = Date.parse('2026-12-15T01:00:00.000Z');

const EXPIRY = '2027-01-14T00:00:00.000Z';

const BEFORE: BrowserCoordinationMetadata = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '1',
    expiresAt: EXPIRY,
  },
  operation: {
    id: ID,
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: null,
};

const RESPONSE = {
  operationId: ID,
  userId: '18000000-0000-4000-8000-000000000003',
  sessionId: '18000000-0000-4000-8000-000000000004',
  contextRevision: '2',
  contextExpiresAt: EXPIRY,
  sessionCreatedAt: '2026-12-15T00:00:00.000Z',
  sessionExpiresAt: EXPIRY,
  refreshCookieSlot: 'c'.repeat(64),
  refreshGeneration: '0',
};

const COMMITTED = acceptCommittedSessionMetadata(
  BEFORE, ID, RESPONSE,
);

describe('authoritative session reconciliation transition', () => {
  it('reconciles a pre-commit snapshot', () => {
    const result = acceptReconciledSessionMetadata(
      BEFORE, RESPONSE, NOW,
    );

    expect(result).toEqual({
      ...COMMITTED,
      operation: null,
    });

    expect(BEFORE.operation?.id).toBe(ID);
  });

  it('reconciles an already persisted committed snapshot', () => {
    expect(acceptReconciledSessionMetadata(
      COMMITTED, RESPONSE, NOW,
    )).toEqual({
      ...COMMITTED,
      operation: null,
    });
  });

  it('preserves the context slot and metadata version', () => {
    const result = acceptReconciledSessionMetadata(
      BEFORE, RESPONSE, NOW,
    );

    expect(result.context.slot).toBe(BEFORE.context.slot);
    expect(result.version).toBe(2);
    expect(result.preparation).toBeNull();
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    { operationId: '22222222-2222-4222-8222-222222222222' },
    { contextRevision: '0' },
    { contextRevision: '1' },
    { contextRevision: '3' },
    { refreshGeneration: '1' },
    { refreshCookieSlot: 'a'.repeat(64) },
    { refreshCookieSlot: 'b'.repeat(64) },
    { contextExpiresAt: '2027-01-15T00:00:00.000Z' },
    { accessToken: 'unexpected' },
    { refreshToken: 'unexpected' },
    { user: {} },
  ])('rejects inconsistent evidence %#', patch => {
    expect(() => acceptReconciledSessionMetadata(
      BEFORE, { ...RESPONSE, ...patch }, NOW,
    )).toThrow();
  });

  it.each([
    NaN,
    Infinity,
    Date.parse('2026-12-14T23:59:59.999Z'),
    Date.parse('2026-12-16T00:00:00.000Z'),
    Date.parse(EXPIRY),
  ])('rejects invalid or expired time %#', now => {
    expect(() => acceptReconciledSessionMetadata(
      BEFORE, RESPONSE, now,
    )).toThrow();
  });

  it('rejects missing operation metadata', () => {
    expect(() => acceptReconciledSessionMetadata(
      { ...BEFORE, operation: null },
      RESPONSE,
      NOW,
    )).toThrow();
  });

  it('rejects challenge reconciliation', () => {
    expect(() => acceptReconciledSessionMetadata(
      {
        ...BEFORE,
        operation: {
          ...BEFORE.operation!,
          kind: 'GOOGLE_CHALLENGE',
        },
      },
      RESPONSE,
      NOW,
    )).toThrow();
  });

  it('rejects conflicting committed refresh metadata', () => {
    expect(() => acceptReconciledSessionMetadata(
      {
        ...COMMITTED,
        refresh: {
          ...COMMITTED.refresh!,
          slot: 'd'.repeat(64),
        },
      },
      RESPONSE,
      NOW,
    )).toThrow();
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('reconciles %s without extending lifetime', kind => {
    const original: BrowserCoordinationMetadata = {
      ...BEFORE,
      operation: {
        ...BEFORE.operation!,
        kind,
      },
      refresh: {
        slot: 'd'.repeat(64),
        generation: '4',
        expiresAt: EXPIRY,
      },
    };

    const rotated = {
      ...RESPONSE,
      refreshGeneration: '5',
    };

    const result = acceptReconciledSessionMetadata(
      original, rotated, NOW,
    );

    expect(result.refresh).toEqual({
      slot: rotated.refreshCookieSlot,
      generation: '5',
      expiresAt: EXPIRY,
    });

    expect(result.operation).toBeNull();

    const committed = acceptCommittedSessionMetadata(
      original, ID, rotated,
    );

    expect(acceptReconciledSessionMetadata(
      committed, rotated, NOW,
    )).toEqual(result);

    for (const generation of ['0', '4', '6']) {
      expect(() => acceptReconciledSessionMetadata(
        original,
        {
          ...rotated,
          refreshGeneration: generation,
        },
        NOW,
      )).toThrow();
    }

    expect(() => acceptReconciledSessionMetadata(
      original,
      {
        ...rotated,
        refreshCookieSlot: original.refresh!.slot,
      },
      NOW,
    )).toThrow();
  });
});

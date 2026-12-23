import { describe, expect, it } from 'vitest';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptRecoveredRestorationMetadata,
} from './restoration-successor-transition.policy';

const predecessor = Object.freeze({
  operationId: '18000000-0000-4000-8000-000000000001',
  userId: '18000000-0000-4000-8000-000000000002',
  sessionId: '18000000-0000-4000-8000-000000000003',
});

const successor =
  '18000000-0000-4000-8000-000000000004';

const createdAt = '2026-12-18T00:00:00.000Z';
const expiresAt = '2027-01-17T00:00:00.000Z';

function fixture(committed = false) {
  const original: BrowserCoordinationMetadata = {
    version: 1,
    context: {
      slot: 'a'.repeat(64),
      revision: '3',
      expiresAt,
    },
    operation: null,
    refresh: {
      slot: 'b'.repeat(64),
      generation: '0',
      expiresAt,
    },
  };

  const current: BrowserCoordinationMetadata = {
    ...original,
    context: {
      ...original.context,
      revision: committed ? '4' : '3',
    },
    operation: {
      id: successor,
      kind: 'SESSION_RESTORE',
      slot: 'c'.repeat(64),
      expiresAt: '2026-12-19T00:00:00.000Z',
    },
    refresh: {
      slot: committed ? 'd'.repeat(64) : 'b'.repeat(64),
      generation: committed ? '1' : '0',
      expiresAt,
    },
  };

  const response = {
    operationId: successor,
    userId: predecessor.userId,
    sessionId: predecessor.sessionId,
    sessionCreatedAt: createdAt,
    sessionExpiresAt: expiresAt,
    contextExpiresAt: expiresAt,
    contextRevision: '4',
    refreshCookieSlot: 'd'.repeat(64),
    refreshGeneration: '1',
  };

  const verified = {
    outcome: 'ACKNOWLEDGED',
    contextRevision: '4',
  };

  return { original, current, response, verified };
}

function accept(f: ReturnType<typeof fixture>) {
  return acceptRecoveredRestorationMetadata(
    f.original,
    f.current,
    predecessor,
    '2',
    f.response,
    f.verified,
  );
}

describe('Recovered restoration metadata transition', () => {
  it.each([false, true])(
    'finalizes exact recovered metadata, committed=%s',
    committed => {
      const f = fixture(committed);
      const before = JSON.stringify(f);

      const result = accept(f);

      expect(result.operation).toBeNull();
      expect(result.context.revision).toBe('4');
      expect(result.refresh).toEqual({
        slot: 'd'.repeat(64),
        generation: '1',
        expiresAt,
      });

      expect(result.context.expiresAt).toBe(expiresAt);
      expect(Object.isFrozen(result)).toBe(true);
      expect(JSON.stringify(f)).toBe(before);
    },
  );

  it.each([
    { operationId: predecessor.operationId },
    { userId: predecessor.sessionId },
    { sessionId: predecessor.userId },
    { contextRevision: '5' },
    { refreshGeneration: '0' },
    { refreshGeneration: '2' },
    { refreshCookieSlot: 'b'.repeat(64) },
    { contextExpiresAt: '2027-01-18T00:00:00.000Z' },
    { sessionExpiresAt: '2027-01-18T00:00:00.000Z' },
    { sessionCreatedAt: '2026-12-19T00:00:00.000Z' },
  ])('rejects contradictory recovery response %#', patch => {
    const f = fixture();

    Object.assign(f.response, patch);

    expect(() => accept(f)).toThrow();
  });

  it.each([
    'SESSION_COMMITTED',
    'PENDING',
    'RECOVERED',
    'SUPERSEDED',
  ])('rejects unacknowledged status %s', outcome => {
    const f = fixture();

    f.verified.outcome = outcome;

    expect(() => accept(f)).toThrow();
  });

  it('rejects contradictory verified revision', () => {
    const f = fixture();

    f.verified.contextRevision = '5';

    expect(() => accept(f)).toThrow();
  });

  it('rejects substituted committed refresh slot', () => {
    const f = fixture(true);

    f.response.refreshCookieSlot = 'e'.repeat(64);

    expect(() => accept(f)).toThrow();
  });

  it('rejects a substituted original revision', () => {
    const f = fixture();

    expect(() => acceptRecoveredRestorationMetadata(
      f.original,
      f.current,
      predecessor,
      '1',
      f.response,
      f.verified,
    )).toThrow();
  });
});

import { describe, expect, it, vi } from 'vitest';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  beginDurablePreparationMetadata,
  acceptDurablePreparationMetadata,
  acceptDurableCancellationMetadata,
  attachPreparedOperationMetadata,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

const ID = '18000000-0000-4000-8000-000000000001';
const OTHER = '18000000-0000-4000-8000-000000000002';

const active = parseBrowserCoordinationMetadata({
  version: 1,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: null,
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
});

const marker = beginDurablePreparationMetadata(
  active, ID, 'EMAIL_LOGIN',
);

const response = {
  requestId: ID,
  operationId: OTHER,
  kind: 'EMAIL_LOGIN' as const,
  operationSlot: 'b'.repeat(64),
  expiresAt: '2026-12-16T00:00:00.000Z',
};

describe('durable browser preparation metadata', () => {
  it('preserves existing version one records', () => {
    expect(active.version).toBe(1);
    expect(Object.hasOwn(active, 'preparation')).toBe(false);
  });

  it('creates a frozen version two marker', () => {
    expect(marker.version).toBe(2);
    expect(marker.preparation).toEqual({
      requestId: ID,
      kind: 'EMAIL_LOGIN',
      contextRevision: '2',
    });
    expect(Object.isFrozen(marker.preparation)).toBe(true);
    expect(marker.context).toEqual(active.context);
    expect(marker.refresh).toEqual(active.refresh);
    expect(marker.operation).toBeNull();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('supports preparation kind %s', kind => {
    expect(beginDurablePreparationMetadata(
      active, ID, kind,
    ).preparation?.kind).toBe(kind);
  });

  it.each([
    '',
    'invalid',
    ID + ' ',
    'A8000000-0000-4000-8000-000000000001',
  ])('rejects malformed request ID %#', requestId => {
    expect(() => beginDurablePreparationMetadata(
      active, requestId, 'EMAIL_LOGIN',
    )).toThrow();
  });

  it('rejects unsupported enrollment preparation', () => {
    expect(() => beginDurablePreparationMetadata(
      active, ID, 'GOOGLE_ENROLLMENT' as never,
    )).toThrow();
  });

  it('rejects an inactive context', () => {
    expect(() => beginDurablePreparationMetadata({
      ...active,
      context: { ...active.context, revision: '0' },
    }, ID, 'EMAIL_LOGIN')).toThrow();
  });

  it('rejects replacement of an unresolved marker', () => {
    expect(() => beginDurablePreparationMetadata(
      marker, OTHER, 'EMAIL_LOGIN',
    )).toThrow();
  });

  it('rejects a mismatched marker revision', () => {
    expect(() => parseBrowserCoordinationMetadata({
      ...marker,
      preparation: {
        ...marker.preparation,
        contextRevision: '3',
      },
    })).toThrow();
  });

  it('rejects missing version two preparation fields', () => {
    expect(() => parseBrowserCoordinationMetadata({
      ...active, version: 2,
    })).toThrow();
  });

  it('rejects markers disguised as version one', () => {
    expect(() => parseBrowserCoordinationMetadata({
      ...marker, version: 1,
    })).toThrow();
  });

  it.each([
    'password',
    'accessToken',
    'refreshToken',
    'recoveryCredential',
    'googleCredential',
    'browserBinding',
    'email',
    'nonce',
  ])('rejects unauthorized marker field %s', field => {
    expect(() => parseBrowserCoordinationMetadata({
      ...marker,
      preparation: {
        ...marker.preparation,
        [field]: 'synthetic',
      },
    })).toThrow();
  });

  it('rejects marker accessors without executing them', () => {
    const getter = vi.fn(() => ID);
    const preparation = Object.defineProperty(
      { ...marker.preparation },
      'requestId',
      { enumerable: true, get: getter },
    );

    expect(() => parseBrowserCoordinationMetadata({
      ...marker, preparation,
    })).toThrow();

    expect(getter).not.toHaveBeenCalled();
  });

  it('replaces the marker with exact operation metadata', () => {
    const result = acceptDurablePreparationMetadata(
      marker, response,
    );

    expect(result.preparation).toBeNull();
    expect(result.operation).toEqual({
      id: OTHER,
      kind: 'EMAIL_LOGIN',
      slot: response.operationSlot,
      expiresAt: response.expiresAt,
    });
    expect(result.refresh).toEqual(active.refresh);
    expect(marker.preparation?.requestId).toBe(ID);
  });

  it.each([
    { ...response, requestId: OTHER },
    { ...response, kind: 'GOOGLE_LOGIN' as const },
    { ...response, operationSlot: active.context.slot },
    { ...response, operationSlot: active.refresh!.slot },
    { ...response, expiresAt: 'invalid' },
  ])('rejects substituted preparation response %#', value => {
    expect(() => acceptDurablePreparationMetadata(
      marker, value,
    )).toThrow();
  });

  it('rejects operation attachment without consuming marker', () => {
    expect(() => attachPreparedOperationMetadata(
      marker,
      {
        id: OTHER,
        kind: 'EMAIL_LOGIN',
        slot: response.operationSlot,
        expiresAt: response.expiresAt,
      },
      'EMAIL_LOGIN',
    )).toThrow();
  });

  it('rejects simultaneous operation and preparation metadata', () => {
    const accepted = acceptDurablePreparationMetadata(
      marker, response,
    );

    expect(() => parseBrowserCoordinationMetadata({
      ...accepted,
      preparation: marker.preparation,
    })).toThrow();
  });

  it('clears only the matching confirmed cancellation', () => {
    const result = acceptDurableCancellationMetadata(
      marker, { requestId: ID, cancelled: true },
    );

    expect(result.preparation).toBeNull();
    expect(result.context).toEqual(active.context);
    expect(result.refresh).toEqual(active.refresh);
    expect(result.operation).toBeNull();
  });

  it.each([
    { requestId: OTHER, cancelled: true },
    { requestId: ID, cancelled: false },
  ])('preserves marker on invalid cancellation %#', value => {
    expect(() => acceptDurableCancellationMetadata(
      marker, value,
    )).toThrow();
  });

  it('detects changed preparation snapshots', () => {
    expect(sameBrowserMetadata(active, marker)).toBe(false);

    expect(sameBrowserMetadata(
      marker, JSON.parse(JSON.stringify(marker)),
    )).toBe(true);
  });

  it('preserves the marker across storage adapter recreation', () => {
    let raw: string | null = null;

    const adapter = {
      getItem: () => raw,
      setItem: (_key: string, value: string) => {
        raw = value;
      },
    };

    expect(new BrowserCoordinationStorage(adapter)
      .write(marker)).toBe('SAVED');

    expect(new BrowserCoordinationStorage(adapter)
      .read()).toEqual({
        kind: 'AVAILABLE',
        metadata: marker,
      });
  });
});

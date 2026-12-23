import { describe, expect, it } from 'vitest';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  acceptRecoveredOperationMetadata,
  BrowserMetadataTransitionError,
} from './browser-metadata-transition.policy';

const ID = '18000000-0000-4000-8000-000000000001';

const RAW = {
  version: 2,
  preparation: null,
  context: {
    slot: 'a'.repeat(64),
    revision: '2',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
  operation: {
    id: ID,
    kind: 'EMAIL_LOGIN',
    slot: 'b'.repeat(64),
    expiresAt: '2026-12-16T00:00:00.000Z',
  },
  refresh: {
    slot: 'c'.repeat(64),
    generation: '1',
    expiresAt: '2027-01-01T00:00:00.000Z',
  },
};

const RESPONSE = {
  operationId: ID,
  outcome: 'RECOVERED',
  contextRevision: '4',
};

describe('recovered operation metadata finalization', () => {
  it.each(['2', '3', '4'])(
    'builds a candidate at recovered revision %s',
    revision => {
      const original = parseBrowserCoordinationMetadata(RAW);

      const result = acceptRecoveredOperationMetadata(
        original,
        {
          ...RESPONSE,
          contextRevision: revision,
        },
      );

      expect(result).toEqual({
        ...RAW,
        context: {
          ...RAW.context,
          revision,
        },
        operation: null,
        refresh: null,
      });

      expect(original.operation?.id).toBe(ID);
      expect(original.refresh?.slot).toBe(RAW.refresh.slot);
      expect(original.context.revision).toBe('2');

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.context)).toBe(true);
    },
  );

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('supports recovered %s candidates', kind => {
    const original = parseBrowserCoordinationMetadata({
      ...RAW,
      operation: {
        ...RAW.operation,
        kind,
      },
    });

    const result = acceptRecoveredOperationMetadata(
      original,
      RESPONSE,
    );

    expect(result.operation).toBeNull();
    expect(result.refresh).toBeNull();
  });

  it.each([
    '0',
    '1',
    '5',
    '02',
    '-1',
    '2.0',
    '2\n',
    '9223372036854775808',
  ])('rejects invalid revision %j', revision => {
    const original = parseBrowserCoordinationMetadata(RAW);

    expect(() => acceptRecoveredOperationMetadata(
      original,
      {
        ...RESPONSE,
        contextRevision: revision,
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'ACCOUNT_COMMITTED',
    'REPLAY_REVOKED',
    'ACKNOWLEDGED',
    'ACKNOWLEDGEMENT_REQUIRED',
    'CONTINUE_ENROLLMENT',
    'HANDED_OFF',
    'SUPERSEDED',
    'UNAVAILABLE',
  ])('rejects non-recovered outcome %s', outcome => {
    const original = parseBrowserCoordinationMetadata(RAW);

    expect(() => acceptRecoveredOperationMetadata(
      original,
      {
        ...RESPONSE,
        outcome,
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects substituted operation identity', () => {
    const original = parseBrowserCoordinationMetadata(RAW);

    expect(() => acceptRecoveredOperationMetadata(
      original,
      {
        ...RESPONSE,
        operationId: '18000000-0000-4000-8000-000000000002',
      },
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects Google challenge finalization', () => {
    const original = parseBrowserCoordinationMetadata({
      ...RAW,
      operation: {
        ...RAW.operation,
        kind: 'GOOGLE_CHALLENGE',
      },
    });

    expect(() => acceptRecoveredOperationMetadata(
      original,
      RESPONSE,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects missing operation metadata', () => {
    const original = parseBrowserCoordinationMetadata({
      ...RAW,
      operation: null,
    });

    expect(() => acceptRecoveredOperationMetadata(
      original,
      RESPONSE,
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('preserves context lifetime and slot', () => {
    const original = parseBrowserCoordinationMetadata(RAW);

    const result = acceptRecoveredOperationMetadata(
      original,
      RESPONSE,
    );

    expect(result.context.expiresAt)
      .toBe(original.context.expiresAt);

    expect(result.context.slot)
      .toBe(original.context.slot);
  });

  it('supports existing version-one metadata', () => {
    const original = parseBrowserCoordinationMetadata({
      version: 1,
      context: RAW.context,
      operation: RAW.operation,
      refresh: RAW.refresh,
    });

    const result = acceptRecoveredOperationMetadata(
      original,
      RESPONSE,
    );

    expect(result.version).toBe(1);
    expect(result.operation).toBeNull();
    expect(result.refresh).toBeNull();
    expect(result).not.toHaveProperty('preparation');
  });
});

import { describe, expect, it } from 'vitest';

import {
  acceptAcknowledgedLogoutMetadata,
  acceptCancelledLogoutPreparationMetadata,
  acceptLogoutPreparationMetadata,
  assertCommittedLogoutExecutionMetadata,
  assertLogoutConfirmationMetadata,
  beginLogoutPreparationMetadata,
  logoutOperationReference,
  parseBrowserCoordinationMetadata,
  parseBrowserLogoutMetadata,
  readLogoutStatusMetadata,
  sameBrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

const CONTEXT_SLOT = 'a'.repeat(64);
const REFRESH_SLOT = 'b'.repeat(64);
const OPERATION_SLOT = 'c'.repeat(64);

const REQUEST = '11111111-1111-4111-8111-111111111111';
const OPERATION = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

const CONTEXT_EXPIRY = '2027-01-18T12:00:00.000Z';
const OPERATION_EXPIRY = '2026-12-20T12:00:00.000Z';

const stable = {
  version: 2 as const,
  context: {
    slot: CONTEXT_SLOT,
    revision: '7',
    expiresAt: CONTEXT_EXPIRY,
  },
  refresh: {
    slot: REFRESH_SLOT,
    generation: '3',
    expiresAt: CONTEXT_EXPIRY,
  },
  operation: null,
  preparation: null,
};

const preparedResponse = {
  requestId: REQUEST,
  operationId: OPERATION,
  kind: 'SESSION_LOGOUT',
  operationSlot: OPERATION_SLOT,
  expiresAt: OPERATION_EXPIRY,
};

const marker = () => beginLogoutPreparationMetadata(stable, REQUEST);

const attached = () => acceptLogoutPreparationMetadata(marker(), preparedResponse);

const pending = {
  operationId: OPERATION,
  outcome: 'PENDING',
  originalRevision: '7',
  contextRevision: '7',
};

const committed = {
  ...pending,
  outcome: 'LOGOUT_COMMITTED',
  contextRevision: '8',
};

const acknowledged = {
  ...committed,
  outcome: 'LOGOUT_ACKNOWLEDGED',
  acknowledgedAt: '2026-12-19T12:30:00.000Z',
};

describe('durable browser logout metadata', () => {
  it('preserves the original context and refresh references', () => {
    const result = marker();
    expect(result.context).toEqual(stable.context);
    expect(result.refresh).toEqual(stable.refresh);
    expect(result.preparation).toEqual({
      requestId: REQUEST,
      kind: 'SESSION_LOGOUT',
      contextRevision: '7',
    });
    expect(result.operation).toBeNull();
  });

  it('supports upgrading a stable version-one snapshot', () => {
    const { preparation, ...rest } = stable;
    expect(beginLogoutPreparationMetadata({ ...rest, version: 1 }, REQUEST).version).toBe(2);
  });

  it('replaces the exact preparation with an operation', () => {
    const result = attached();
    expect(result.preparation).toBeNull();
    expect(result.operation).toEqual({
      id: OPERATION,
      kind: 'SESSION_LOGOUT',
      slot: OPERATION_SLOT,
      expiresAt: OPERATION_EXPIRY,
    });
    expect(result.context).toEqual(stable.context);
    expect(result.refresh).toEqual(stable.refresh);
  });

  it('returns the original operation reference', () => {
    expect(logoutOperationReference(attached())).toEqual({
      contextSlot: CONTEXT_SLOT,
      contextRevision: '7',
      operationSlot: OPERATION_SLOT,
    });
  });

  it('does not allow a preparation-only operation reference', () => {
    expect(() => logoutOperationReference(marker())).toThrow();
  });

  it('rejects logout metadata in the ordinary session parser', () => {
    expect(() => parseBrowserCoordinationMetadata(marker())).toThrow();

    expect(() => parseBrowserCoordinationMetadata(attached())).toThrow();
  });

  it('freezes validated metadata and its nested references', () => {
    const result = attached();
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.context)).toBe(true);
    expect(Object.isFrozen(result.refresh)).toBe(true);
    expect(Object.isFrozen(result.operation)).toBe(true);
  });

  it.each(['', 'invalid', '00000000-0000-0000-0000-000000000000'])(
    'rejects invalid preparation request identity %s',
    (requestId) => {
      expect(() => beginLogoutPreparationMetadata(stable, requestId)).toThrow();
    },
  );

  it.each(['0', '-1', '07', '9223372036854775807', '9223372036854775808'])(
    'rejects unusable original revision %s',
    (revision) => {
      expect(() =>
        beginLogoutPreparationMetadata(
          {
            ...stable,
            context: { ...stable.context, revision },
          },
          REQUEST,
        ),
      ).toThrow();
    },
  );

  it('requires existing refresh metadata', () => {
    expect(() => beginLogoutPreparationMetadata({ ...stable, refresh: null }, REQUEST)).toThrow();
  });

  it('does not replace an unrelated pending operation', () => {
    expect(() =>
      beginLogoutPreparationMetadata(
        {
          ...stable,
          operation: {
            id: OTHER,
            kind: 'EMAIL_LOGIN',
            slot: OPERATION_SLOT,
            expiresAt: OPERATION_EXPIRY,
          },
        },
        REQUEST,
      ),
    ).toThrow();
  });

  it('does not replace an unrelated preparation', () => {
    expect(() =>
      beginLogoutPreparationMetadata(
        {
          ...stable,
          preparation: {
            requestId: OTHER,
            kind: 'EMAIL_LOGIN',
            contextRevision: '7',
          },
        },
        REQUEST,
      ),
    ).toThrow();
  });

  it.each([
    { requestId: OTHER },
    { operationId: 'invalid' },
    { kind: 'SESSION_REFRESH' },
    { operationSlot: CONTEXT_SLOT },
    { operationSlot: REFRESH_SLOT },
    { expiresAt: 'invalid' },
    { accessToken: 'secret' },
  ])('rejects invalid preparation response %j', (change) => {
    expect(() =>
      acceptLogoutPreparationMetadata(marker(), {
        ...preparedResponse,
        ...change,
      }),
    ).toThrow();
  });

  it.each([
    { version: 1 },
    { refresh: null },
    { operation: null },
    { preparation: marker().preparation },
    { accessToken: 'secret' },
    { refreshToken: 'secret' },
  ])('rejects invalid durable snapshot %j', (change) => {
    expect(() =>
      parseBrowserLogoutMetadata({
        ...attached(),
        ...change,
      }),
    ).toThrow();
  });

  it('rejects a mismatched preparation revision', () => {
    expect(() =>
      parseBrowserLogoutMetadata({
        ...marker(),
        preparation: {
          requestId: REQUEST,
          kind: 'SESSION_LOGOUT',
          contextRevision: '8',
        },
      }),
    ).toThrow();
  });

  it('requires exact preparation cancellation confirmation', () => {
    expect(
      acceptCancelledLogoutPreparationMetadata(marker(), {
        requestId: REQUEST,
        cancelled: true,
      }),
    ).toEqual(stable);
  });

  it.each([
    { requestId: OTHER, cancelled: true },
    { requestId: REQUEST, cancelled: false },
    { requestId: REQUEST },
    { requestId: REQUEST, cancelled: 1 },
  ])('rejects invalid cancellation %j', (response) => {
    expect(() => acceptCancelledLogoutPreparationMetadata(marker(), response)).toThrow();
  });

  it('cannot cancel an attached operation as a preparation', () => {
    expect(() =>
      acceptCancelledLogoutPreparationMetadata(attached(), {
        requestId: REQUEST,
        cancelled: true,
      }),
    ).toThrow();
  });

  it('requires confirmed exact operation identity', () => {
    expect(() =>
      assertLogoutConfirmationMetadata(attached(), {
        operationId: OPERATION,
        confirmed: true,
      }),
    ).not.toThrow();

    expect(() =>
      assertLogoutConfirmationMetadata(attached(), {
        operationId: OTHER,
        confirmed: true,
      }),
    ).toThrow();

    expect(() =>
      assertLogoutConfirmationMetadata(attached(), {
        operationId: OPERATION,
        confirmed: false,
      }),
    ).toThrow();
  });

  it('validates execution without advancing local metadata', () => {
    const original = attached();

    expect(() =>
      assertCommittedLogoutExecutionMetadata(original, {
        operationId: OPERATION,
        contextRevision: '8',
      }),
    ).not.toThrow();

    expect(original.context.revision).toBe('7');
    expect(original.refresh).toEqual(stable.refresh);
    expect(original.operation?.id).toBe(OPERATION);
  });

  it.each(['7', '9', '08', 8, null])('rejects invalid execution revision %s', (contextRevision) => {
    expect(() =>
      assertCommittedLogoutExecutionMetadata(attached(), {
        operationId: OPERATION,
        contextRevision,
      }),
    ).toThrow();
  });

  it('rejects a different committed operation', () => {
    expect(() =>
      assertCommittedLogoutExecutionMetadata(attached(), {
        operationId: OTHER,
        contextRevision: '8',
      }),
    ).toThrow();
  });

  it('accepts exact pending and committed status', () => {
    expect(readLogoutStatusMetadata(attached(), pending)).toBe('PENDING');

    expect(readLogoutStatusMetadata(attached(), committed)).toBe('LOGOUT_COMMITTED');
  });

  it.each([
    { operationId: OTHER },
    { originalRevision: '6' },
    { originalRevision: '8' },
    { contextRevision: '7' },
    { contextRevision: '9' },
    { outcome: 'SESSION_COMMITTED' },
    { outcome: 'ACKNOWLEDGED' },
    { outcome: 'RECOVERED' },
    { outcome: 'SUPERSEDED' },
  ])('rejects unbound logout status %j', (change) => {
    expect(() =>
      readLogoutStatusMetadata(attached(), {
        ...committed,
        ...change,
      }),
    ).toThrow();
  });

  it('rejects a pending status at an advanced revision', () => {
    expect(() =>
      readLogoutStatusMetadata(attached(), {
        ...pending,
        contextRevision: '8',
      }),
    ).toThrow();
  });

  it('clears refresh and operation only after exact acknowledgement', () => {
    const original = attached();

    const result = acceptAcknowledgedLogoutMetadata(original, acknowledged);

    expect(result).toEqual({
      version: 2,
      context: {
        ...stable.context,
        revision: '8',
      },
      preparation: null,
      operation: null,
      refresh: null,
    });

    expect(original.context.revision).toBe('7');
    expect(original.refresh).toEqual(stable.refresh);
  });

  it.each([
    { operationId: OTHER },
    { outcome: 'LOGOUT_COMMITTED' },
    { outcome: 'ACKNOWLEDGED' },
    { originalRevision: '6' },
    { originalRevision: '8' },
    { contextRevision: '7' },
    { contextRevision: '9' },
    { contextRevision: '08' },
    { acknowledgedAt: 'invalid' },
    { acknowledgedAt: OPERATION_EXPIRY },
    { acknowledgedAt: '2026-12-21T12:00:00.000Z' },
    { accessToken: 'secret' },
  ])('rejects invalid acknowledgement %j', (change) => {
    const original = attached();

    expect(() =>
      acceptAcknowledgedLogoutMetadata(original, {
        ...acknowledged,
        ...change,
      }),
    ).toThrow();

    expect(original.context.revision).toBe('7');
    expect(original.refresh).toEqual(stable.refresh);
  });

  it('rejects acknowledgement without an attached operation', () => {
    expect(() => acceptAcknowledgedLogoutMetadata(marker(), acknowledged)).toThrow();
  });

  it('compares exact durable logout snapshots', () => {
    const original = attached();

    expect(sameBrowserLogoutMetadata(original, JSON.parse(JSON.stringify(original)))).toBe(true);

    expect(sameBrowserLogoutMetadata(original, marker())).toBe(false);

    expect(sameBrowserLogoutMetadata(original, stable)).toBe(false);

    expect(
      sameBrowserLogoutMetadata(original, {
        ...original,
        refresh: {
          ...original.refresh,
          generation: '4',
        },
      }),
    ).toBe(false);
  });

  it('rejects unexpected credential-bearing metadata fields', () => {
    expect(() =>
      parseBrowserLogoutMetadata({
        ...attached(),
        refresh: {
          ...stable.refresh,
          credential: 'secret',
        },
      }),
    ).toThrow();
  });
});

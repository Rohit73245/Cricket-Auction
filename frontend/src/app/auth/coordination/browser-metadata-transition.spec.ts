import { describe, expect, it } from 'vitest';

import {
  attachPreparedOperationMetadata,
  assertOperationConfirmation,
  BrowserMetadataTransitionError,
  confirmContextMetadata,
  contextReference,
  createPreparedContextMetadata,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

const response = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '0',
  expiresAt: '2027-01-14T00:00:00.000Z',
};

const prepared = createPreparedContextMetadata(response);

const confirmation = {
  ...response,
  contextRevision: '1',
};

const active = confirmContextMetadata(
  prepared,
  confirmation,
);

const operation = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'EMAIL_LOGIN',
  slot: 'b'.repeat(64),
  expiresAt: '2026-12-16T00:00:00.000Z',
} as const;

const pending = attachPreparedOperationMetadata(
  active,
  operation,
  'EMAIL_LOGIN',
);

describe('browser metadata transitions', () => {
  it('creates only a prepared context', () => {
    expect(prepared).toEqual({
      version: 1,
      context: {
        slot: response.contextSlot,
        revision: '0',
        expiresAt: response.expiresAt,
      },
      operation: null,
      refresh: null,
    });
  });

  it.each(['1', '2', '-1', '01'])(
    'rejects unexpected initial revision %s',
    contextRevision => {
      expect(() => createPreparedContextMetadata({
        ...response,
        contextRevision,
      })).toThrow(BrowserMetadataTransitionError);
    },
  );

  it('confirms the exact prepared context', () => {
    expect(active.context.revision).toBe('1');
    expect(active.context.slot).toBe(prepared.context.slot);
    expect(active.context.expiresAt)
      .toBe(prepared.context.expiresAt);
    expect(prepared.context.revision).toBe('0');
  });

  it('rejects substituted context slots', () => {
    expect(() => confirmContextMetadata(prepared, {
      ...confirmation,
      contextSlot: 'c'.repeat(64),
    })).toThrow(BrowserMetadataTransitionError);
  });

  it.each(['0', '2', '3'])(
    'rejects unexpected confirmation revision %s',
    contextRevision => {
      expect(() => confirmContextMetadata(prepared, {
        ...confirmation,
        contextRevision,
      })).toThrow(BrowserMetadataTransitionError);
    },
  );

  it('rejects context lifetime changes', () => {
    expect(() => confirmContextMetadata(prepared, {
      ...confirmation,
      expiresAt: '2027-01-15T00:00:00.000Z',
    })).toThrow(BrowserMetadataTransitionError);
  });

  it('does not reconfirm an active context locally', () => {
    expect(() => confirmContextMetadata(active, confirmation))
      .toThrow(BrowserMetadataTransitionError);
  });

  it('rejects mutation references from prepared contexts', () => {
    expect(() => contextReference(prepared))
      .toThrow(BrowserMetadataTransitionError);
  });

  it('projects only the context reference', () => {
    expect(contextReference(active)).toEqual({
      contextSlot: active.context.slot,
      contextRevision: '1',
    });
  });

  it('attaches a matching prepared operation', () => {
    expect(pending.operation).toEqual(operation);
    expect(active.operation).toBeNull();
    expect(pending.context).toEqual(active.context);
  });

  it('does not overwrite an unresolved operation', () => {
    expect(() => attachPreparedOperationMetadata(
      pending,
      {
        ...operation,
        slot: 'c'.repeat(64),
      },
      'EMAIL_LOGIN',
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects operation preparation on inactive contexts', () => {
    expect(() => attachPreparedOperationMetadata(
      prepared,
      operation,
      'EMAIL_LOGIN',
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects a mismatched operation kind', () => {
    expect(() => attachPreparedOperationMetadata(
      active,
      operation,
      'SESSION_REFRESH',
    )).toThrow(BrowserMetadataTransitionError);
  });

  it('preserves existing refresh metadata', () => {
    const refresh = {
      slot: 'c'.repeat(64),
      generation: '5',
      expiresAt: response.expiresAt,
    };

    const result = attachPreparedOperationMetadata(
      { ...active, refresh },
      operation,
      'EMAIL_LOGIN',
    );

    expect(result.refresh).toEqual(refresh);
  });

  it('projects only the operation reference', () => {
    expect(operationReference(pending)).toEqual({
      contextSlot: active.context.slot,
      contextRevision: '1',
      operationSlot: operation.slot,
    });
  });

  it('rejects missing operation references', () => {
    expect(() => operationReference(active))
      .toThrow(BrowserMetadataTransitionError);
  });

  it('accepts exact operation confirmation', () => {
    expect(() => assertOperationConfirmation(pending, {
      operationId: operation.id,
      confirmed: true,
    })).not.toThrow();
  });

  it('rejects substituted operation confirmation', () => {
    expect(() => assertOperationConfirmation(pending, {
      operationId: '22222222-2222-4222-8222-222222222222',
      confirmed: true,
    })).toThrow(BrowserMetadataTransitionError);
  });

  it('rejects negative confirmation', () => {
    expect(() => assertOperationConfirmation(pending, {
      operationId: operation.id,
      confirmed: false,
    })).toThrow(BrowserMetadataTransitionError);
  });

  it('compares equivalent validated snapshots', () => {
    expect(sameBrowserMetadata(
      pending,
      JSON.parse(JSON.stringify(pending)),
    )).toBe(true);
  });

  it('detects stale context revisions', () => {
    expect(sameBrowserMetadata(pending, {
      ...pending,
      context: {
        ...pending.context,
        revision: '2',
      },
    })).toBe(false);
  });

  it('detects missing operation metadata', () => {
    expect(sameBrowserMetadata(pending, active))
      .toBe(false);
  });

  it('rejects invalid snapshots', () => {
    expect(sameBrowserMetadata(null, null)).toBe(false);
    expect(sameBrowserMetadata(pending, {
      ...pending,
      accessToken: 'synthetic',
    })).toBe(false);
  });
});

describe('explicit enrollment preparation restriction', () => {
  it('rejects enrollment even with a forged expected kind', () => {
    expect(() => attachPreparedOperationMetadata(
      active,
      {
        ...operation,
        kind: 'GOOGLE_ENROLLMENT',
      },
      'GOOGLE_ENROLLMENT' as unknown as 'EMAIL_LOGIN',
    )).toThrow(BrowserMetadataTransitionError);
  });
});

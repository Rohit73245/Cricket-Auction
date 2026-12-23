import { describe, expect, it } from 'vitest';

import {
  AuthResponseValidationError,
  parseCoordinatedContextResponse,
  parseCoordinatedOperationResponse,
  parseCoordinatedConfirmationResponse,
  parseCoordinatedStatusResponse,
  parseCoordinatedRecoveryResponse,
  parseCoordinatedAcknowledgementResponse,
  parseCoordinatedSessionResponse,
} from './auth-response.validation';

describe('coordinated authentication response validation', () => {
  const id = '12345678-1234-4234-8234-123456789abc';
  const slot = 'a'.repeat(64);
  const expiresAt = '2027-01-14T00:00:00.000Z';

  const context = {
    contextSlot: slot,
    contextRevision: '1',
    expiresAt,
  };

  const operation = {
    operationId: id,
    kind: 'EMAIL_LOGIN',
    operationSlot: slot,
    expiresAt,
  };

  const confirmation = {
    operationId: id,
    confirmed: true,
  };

  const status = {
    outcome: 'SESSION_COMMITTED',
    contextRevision: '2',
  };

  const recovery = {
    outcome: 'RECOVERED',
    contextRevision: '3',
  };

  const acknowledgement = {
    acknowledged: true,
    outcome: 'SESSION',
  };

  const session = {
    userId: id,
    sessionId: '87654321-4321-4321-8321-abcdef123456',
    accessToken: 'header.payload.signature',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionCreatedAt: '2026-12-15T00:00:00.000Z',
    sessionExpiresAt: expiresAt,
    refreshCookieSlot: slot,
    refreshGeneration: '0',
    contextRevision: '2',
  };

  const contracts = [
    ['context', parseCoordinatedContextResponse, context],
    ['operation', parseCoordinatedOperationResponse, operation],
    ['confirmation', parseCoordinatedConfirmationResponse, confirmation],
    ['status', parseCoordinatedStatusResponse, status],
    ['recovery', parseCoordinatedRecoveryResponse, recovery],
    ['acknowledgement', parseCoordinatedAcknowledgementResponse, acknowledgement],
    ['session', parseCoordinatedSessionResponse, session],
  ] as const;

  describe.each(contracts)('%s response', (_name, parse, valid) => {
    it('accepts the exact public response', () => {
      expect(parse(valid)).toEqual(valid);
      expect(Object.isFrozen(parse(valid))).toBe(true);
    });

    it('rejects extra credential properties', () => {
      expect(() => parse({
        ...valid,
        refreshToken: 'private-fixture',
      })).toThrow(AuthResponseValidationError);
    });

    it('rejects missing properties', () => {
      const copy: Record<string, unknown> = { ...valid };
      delete copy[Object.keys(copy)[0]];

      expect(() => parse(copy))
        .toThrow(AuthResponseValidationError);
    });

    it('rejects accessor properties without invoking them', () => {
      const copy = { ...valid };

      Object.defineProperty(copy, Object.keys(copy)[0], {
        enumerable: true,
        get() {
          throw new Error('Accessor must not execute');
        },
      });

      expect(() => parse(copy))
        .toThrow(AuthResponseValidationError);
    });

    it.each([null, undefined, [], false, 42, 'invalid'])(
      'rejects invalid body %#',
      value => {
        expect(() => parse(value))
          .toThrow(AuthResponseValidationError);
      },
    );
  });

  it.each([
    '', '00', '01', '-1', '+1', '1.0', '1e3',
    ' 1', '1 ', '1\n', '9223372036854775808',
    1, null, undefined,
  ])('rejects invalid revision %#', contextRevision => {
    expect(() => parseCoordinatedContextResponse({
      ...context, contextRevision,
    })).toThrow(AuthResponseValidationError);
  });

  it.each(['0', '1', '9223372036854775807'])(
    'accepts canonical revision %s',
    contextRevision => {
      expect(parseCoordinatedContextResponse({
        ...context, contextRevision,
      }).contextRevision).toBe(contextRevision);
    },
  );

  it.each([
    '', 'a'.repeat(63), 'a'.repeat(65),
    'A'.repeat(64), 'g'.repeat(64),
    'a'.repeat(64) + '\n', null,
  ])('rejects invalid cookie slot %#', contextSlot => {
    expect(() => parseCoordinatedContextResponse({
      ...context, contextSlot,
    })).toThrow(AuthResponseValidationError);
  });

  it.each([
    'EMAIL_LOGIN', 'GOOGLE_CHALLENGE', 'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT', 'SESSION_REFRESH', 'SESSION_RESTORE',
  ])('accepts supported operation %s', kind => {
    expect(parseCoordinatedOperationResponse({
      ...operation, kind,
    }).kind).toBe(kind);
  });

  it.each(['SESSION_LOGOUT', 'PASSWORD_RESET', '', null])(
    'rejects unsupported operation %#',
    kind => {
      expect(() => parseCoordinatedOperationResponse({
        ...operation, kind,
      })).toThrow(AuthResponseValidationError);
    },
  );

  it.each([
    'PENDING', 'SESSION_COMMITTED', 'ACCOUNT_COMMITTED',
    'REPLAY_REVOKED', 'ACKNOWLEDGED', 'RECOVERED',
    'HANDED_OFF', 'SUPERSEDED',
  ])('accepts status %s', outcome => {
    expect(parseCoordinatedStatusResponse({
      ...status, outcome,
    }).outcome).toBe(outcome);
  });

  it.each(['UNAVAILABLE', 'AUTHENTICATED', '', null])(
    'rejects unsupported successful status %#',
    outcome => {
      expect(() => parseCoordinatedStatusResponse({
        ...status, outcome,
      })).toThrow(AuthResponseValidationError);
    },
  );

  it.each([
    'RECOVERED', 'CONTINUE_ENROLLMENT',
    'ACKNOWLEDGEMENT_REQUIRED',
  ])('accepts recovery outcome %s', outcome => {
    expect(parseCoordinatedRecoveryResponse({
      ...recovery, outcome,
    }).outcome).toBe(outcome);
  });

  it.each(['SESSION', 'REVOKED'])(
    'accepts acknowledgement outcome %s',
    outcome => {
      expect(parseCoordinatedAcknowledgementResponse({
        ...acknowledgement, outcome,
      }).outcome).toBe(outcome);
    },
  );

  it.each([
    '2027-01-13T23:59:59.999Z',
    '2027-01-14T00:00:00.001Z',
    '2026-12-15T00:00:00.000Z',
    'invalid',
  ])('rejects invalid absolute session lifetime %s', sessionExpiresAt => {
    expect(() => parseCoordinatedSessionResponse({
      ...session, sessionExpiresAt,
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects false confirmation', () => {
    expect(() => parseCoordinatedConfirmationResponse({
      ...confirmation, confirmed: false,
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects false acknowledgement', () => {
    expect(() => parseCoordinatedAcknowledgementResponse({
      ...acknowledgement, acknowledged: false,
    })).toThrow(AuthResponseValidationError);
  });
});

import { describe, expect, it } from 'vitest';

import {
  AuthResponseValidationError,
  parseCoordinatedPreparationStatusResponse as status,
  parseCoordinatedPreparationCancellationResponse as cancel,
} from './auth-response.validation';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const EXPIRES = '2026-12-16T12:00:00.000Z';

const eligible = {
  requestId: ID,
  outcome: 'ABANDONABLE',
  operationId: OTHER,
  expiresAt: EXPIRES,
};

describe('Durable preparation response validation', () => {
  for (const outcome of ['NOT_RECORDED', 'CANCELLED']) {
    it('accepts exact ' + outcome, () => {
      const value = { requestId: ID, outcome };
      const result = status(value, ID);
      expect(result).toEqual(value);
      expect(Object.isFrozen(result)).toBe(true);
    });
  }

  it('accepts exact abandonable metadata', () => {
    expect(status(eligible, ID)).toEqual(eligible);
    expect(Object.isFrozen(status(eligible, ID))).toBe(true);
  });

  const invalidStatuses: unknown[] = [
    null,
    [],
    {},
    { requestId: ID, outcome: 'NONE' },
    { requestId: ID, outcome: 'NOT_FOUND' },
    { requestId: ID, outcome: 'PREPARED' },
    { requestId: OTHER, outcome: 'CANCELLED' },
    { requestId: ID, outcome: 'NOT_RECORDED', token: 'unexpected' },
    { ...eligible, requestId: OTHER },
    { ...eligible, operationId: 'invalid' },
    { ...eligible, expiresAt: '2026-12-16' },
    { ...eligible, operationSlot: 'a'.repeat(64) },
    { ...eligible, recoveryCredential: 'unexpected' },
    { ...eligible, expiresAt: null },
    { requestId: ID, outcome: 'ABANDONABLE' },
    Object.create({ requestId: ID, outcome: 'CANCELLED' }),
  ];

  invalidStatuses.forEach((value, index) => {
    it('rejects malformed status ' + index, () => {
      expect(() => status(value, ID))
        .toThrow(AuthResponseValidationError);
    });
  });

  it('rejects an accessor without invoking it', () => {
    let invoked = false;
    const value = {
      requestId: ID,
      get outcome() {
        invoked = true;
        return 'CANCELLED';
      },
    };

    expect(() => status(value, ID))
      .toThrow(AuthResponseValidationError);

    expect(invoked).toBe(false);
  });

  it('accepts exact frozen cancellation confirmation', () => {
    const value = { requestId: ID, cancelled: true };
    const result = cancel(value, ID);

    expect(result).toEqual(value);
    expect(Object.isFrozen(result)).toBe(true);
  });

  const invalidCancellations: unknown[] = [
    null,
    {},
    [],
    { requestId: OTHER, cancelled: true },
    { requestId: ID, cancelled: false },
    { requestId: ID, cancelled: 'true' },
    { requestId: ID, cancelled: 1 },
    { requestId: ID, cancelled: true, token: 'unexpected' },
    { requestId: 'invalid', cancelled: true },
  ];

  invalidCancellations.forEach((value, index) => {
    it('rejects malformed cancellation ' + index, () => {
      expect(() => cancel(value, ID))
        .toThrow(AuthResponseValidationError);
    });
  });
});

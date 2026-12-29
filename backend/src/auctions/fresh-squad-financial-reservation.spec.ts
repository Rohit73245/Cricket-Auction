import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  calculateFreshSquadFinancialReservation,
  type FreshSquadFinancialReservationInput,
} from './fresh-squad-financial-reservation.js';

const input: FreshSquadFinancialReservationInput = {
  remainingPurse: '1250000000.00',
  minimumPlayerPrice: '3000000.00',
  minimumSquadSize: 18,
  maximumSquadSize: 25,
  currentSquadSize: 0,
};

describe('exact Fresh Squad financial reservation', () => {
  it('reserves enough minimum-price funding for an empty squad', () => {
    const result =
      calculateFreshSquadFinancialReservation(input);

    expect(result.remainingRequiredSlots).toBe(18);
    expect(result.minimumSquadReserve).toBe('54000000.00');
    expect(result.requiredSlotsAfterPurchase).toBe(17);
    expect(result.reserveAfterPurchase).toBe('51000000.00');
    expect(result.maximumAffordableBid).toBe('1199000000.00');
    expect(result.minimumReserveFunded).toBe(true);
    expect(result.canPurchaseAtMinimumPrice).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('preserves the reserve for all remaining required slots after the next purchase', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        remainingPurse: '200000000.00',
        currentSquadSize: 10,
      });

    expect(result.remainingRequiredSlots).toBe(8);
    expect(result.requiredSlotsAfterPurchase).toBe(7);
    expect(result.reserveAfterPurchase).toBe('21000000.00');
    expect(result.maximumAffordableBid).toBe('179000000.00');
  });

  it('releases the final minimum-slot reserve for the last required purchase', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        remainingPurse: '12000000.00',
        currentSquadSize: 17,
      });

    expect(result.remainingRequiredSlots).toBe(1);
    expect(result.reserveAfterPurchase).toBe('0.00');
    expect(result.maximumAffordableBid).toBe('12000000.00');
  });

  it('does not reserve minimum slots after the minimum squad has been reached', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        currentSquadSize: 20,
      });

    expect(result.minimumSquadReserve).toBe('0.00');
    expect(result.maximumAffordableBid).toBe(
      input.remainingPurse,
    );
  });

  it('prevents purchases when the maximum squad size has been reached', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        currentSquadSize: 25,
      });

    expect(result.maximumSquadReached).toBe(true);
    expect(result.maximumAffordableBid).toBe('0.00');
    expect(result.canPurchaseAtMinimumPrice).toBe(false);
  });

  it('does not expose a negative maximum bid when funding is insufficient', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        remainingPurse: '1000000.00',
      });

    expect(result.minimumReserveFunded).toBe(false);
    expect(result.maximumAffordableBid).toBe('0.00');
    expect(result.canPurchaseAtMinimumPrice).toBe(false);
  });

  it('preserves exact fractional currency units', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        remainingPurse: '10.10',
        minimumPlayerPrice: '0.03',
        minimumSquadSize: 3,
        maximumSquadSize: null,
        currentSquadSize: 0,
      });

    expect(result.minimumSquadReserve).toBe('0.09');
    expect(result.reserveAfterPurchase).toBe('0.06');
    expect(result.maximumAffordableBid).toBe('10.04');
  });

  it.each([
    '-1.00',
    '1.0',
    '0.00',
    '1.001',
  ])('rejects invalid minimum player price: %s', minimumPlayerPrice => {
    expect(() =>
      calculateFreshSquadFinancialReservation({
        ...input,
        minimumPlayerPrice,
      }),
    ).toThrow(/invalid minimum player price/i);
  });

  it('rejects invalid squad counts', () => {
    expect(() =>
      calculateFreshSquadFinancialReservation({
        ...input,
        currentSquadSize: -1,
      }),
    ).toThrow(/invalid squad size/i);
  });

  it('rejects an inconsistent maximum squad limit', () => {
    expect(() =>
      calculateFreshSquadFinancialReservation({
        ...input,
        maximumSquadSize: 17,
      }),
    ).toThrow(/invalid maximum squad size/i);
  });

  it('supports a zero remaining purse but prevents a further purchase', () => {
    const result =
      calculateFreshSquadFinancialReservation({
        ...input,
        remainingPurse: '0.00',
      });

    expect(result.minimumReserveFunded).toBe(false);
    expect(result.maximumAffordableBid).toBe('0.00');
    expect(result.canPurchaseAtMinimumPrice).toBe(false);
  });
});

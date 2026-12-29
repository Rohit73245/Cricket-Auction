export interface FreshSquadFinancialReservationInput {
  readonly remainingPurse: string;

  /**
   * Server-resolved minimum price for the applicable
   * remaining-player reservation policy.
   * Never accept this value directly from a client request.
   */
  readonly minimumPlayerPrice: string;

  readonly minimumSquadSize: number;
  readonly maximumSquadSize: number | null;
  readonly currentSquadSize: number;
}

export interface FreshSquadFinancialReservation {
  readonly remainingRequiredSlots: number;
  readonly requiredSlotsAfterPurchase: number;
  readonly minimumSquadReserve: string;
  readonly reserveAfterPurchase: string;
  readonly maximumAffordableBid: string;
  readonly minimumReserveFunded: boolean;
  readonly canPurchaseAtMinimumPrice: boolean;
  readonly maximumSquadReached: boolean;
}

const DECIMAL_12_2 =
  /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function decimalToMinorUnits(
  value: unknown,
  label: string,
  allowZero: boolean,
): bigint {
  if (
    typeof value !== 'string' ||
    !DECIMAL_12_2.test(value)
  ) {
    throw new Error(`Invalid ${label}`);
  }

  const amount = BigInt(value.replace('.', ''));

  if (!allowZero && amount === 0n) {
    throw new Error(`Invalid ${label}`);
  }

  return amount;
}

function fromMinorUnits(value: bigint): string {
  if (value < 0n) {
    throw new Error('Negative financial amount');
  }

  return (
    `${value / 100n}.` +
    `${value % 100n}`.padStart(2, '0')
  );
}

function validCount(
  value: unknown,
  allowZero: boolean,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= (allowZero ? 0 : 1)
  );
}

/**
 * Pure minimum-squad financial calculation.
 *
 * The caller must provide verified rulebook limits, the
 * authoritative remaining purse and a server-derived price floor.
 *
 * This is a financial lower bound, not proof that all squad,
 * availability, overseas or bidding restrictions are satisfied.
 *
 * No database writes or bid authorization occur here.
 */
export function calculateFreshSquadFinancialReservation(
  input: FreshSquadFinancialReservationInput,
): FreshSquadFinancialReservation {
  const purse = decimalToMinorUnits(
    input.remainingPurse,
    'remaining purse',
    true,
  );

  const price = decimalToMinorUnits(
    input.minimumPlayerPrice,
    'minimum player price',
    false,
  );

  if (
    !validCount(input.minimumSquadSize, false) ||
    !validCount(input.currentSquadSize, true)
  ) {
    throw new Error('Invalid squad size');
  }

  if (
    input.maximumSquadSize !== null &&
    (
      !validCount(input.maximumSquadSize, false) ||
      input.maximumSquadSize < input.minimumSquadSize ||
      input.currentSquadSize > input.maximumSquadSize
    )
  ) {
    throw new Error('Invalid maximum squad size');
  }

  const maximumSquadReached =
    input.maximumSquadSize !== null &&
    input.currentSquadSize === input.maximumSquadSize;

  const remainingRequiredSlots = Math.max(
    0,
    input.minimumSquadSize - input.currentSquadSize,
  );

  const requiredSlotsAfterPurchase = maximumSquadReached
    ? remainingRequiredSlots
    : Math.max(0, remainingRequiredSlots - 1);

  const reserve =
    BigInt(remainingRequiredSlots) * price;

  const reserveAfter =
    BigInt(requiredSlotsAfterPurchase) * price;

  const available = purse - reserveAfter;

  const maximumBid =
    maximumSquadReached || available < 0n
      ? 0n
      : available;

  return Object.freeze({
    remainingRequiredSlots,
    requiredSlotsAfterPurchase,
    minimumSquadReserve: fromMinorUnits(reserve),
    reserveAfterPurchase: fromMinorUnits(reserveAfter),
    maximumAffordableBid: fromMinorUnits(maximumBid),
    minimumReserveFunded: purse >= reserve,
    canPurchaseAtMinimumPrice:
      !maximumSquadReached && maximumBid >= price,
    maximumSquadReached,
  });
}

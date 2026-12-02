export function formatAuctionPrice(
  amount: number | string,
  currency?: string | null,
): string {
  if (amount == null || String(amount).trim() === '') return 'N/A';

  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0) return 'N/A';

  const compact = (divisor: number, unit: string) => {
    const scaled = value / divisor;
    const digits = Number.isInteger(scaled) ? 0 : 2;

    if (Math.abs(Number(scaled.toFixed(digits)) * divisor - value) > 0.001) {
      return null;
    }

    return `₹${scaled.toFixed(digits)} ${unit}`;
  };

  if (currency === 'INR') {
    if (value >= 10000000) {
      const result = compact(10000000, 'Cr');
      if (result) return result;
    }

    if (value >= 100000) {
      const result = compact(100000, 'L');
      if (result) return result;
    }
  }

  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  };

  try {
    return new Intl.NumberFormat(
      currency === 'INR' ? 'en-IN' : 'en-US',
      currency ? { ...options, style: 'currency', currency } : options,
    ).format(value);
  } catch {
    return new Intl.NumberFormat('en-US', options).format(value);
  }
}

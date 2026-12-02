import { formatAuctionPrice } from './auction-price';

describe('Auction price formatter', () => {
  it.each([
    [2000000, 'INR', '₹20 L'],
    [5000000, 'INR', '₹50 L'],
    [20000000, 'INR', '₹2 Cr'],
    [21000000, 'INR', '₹2.10 Cr'],
    [21500000, 'INR', '₹2.15 Cr'],
    [1250000000, 'INR', '₹125 Cr'],
    [1229000000, 'INR', '₹122.90 Cr'],
    [20050000, 'INR', '₹200.50 L'],
    ['20000000.00', 'INR', '₹2 Cr'],
    [0, 'INR', '₹0'],
    [100000, 'USD', '$100,000'],
    [50000, 'GBP', '£50,000'],
    [100000, undefined, '100,000'],
    [-100, 'INR', 'N/A'],
    ['invalid', 'INR', 'N/A'],
    ['', 'INR', 'N/A'],
  ])('formats %s in %s as %s', (amount, currency, expected) => {
    expect(formatAuctionPrice(amount, currency)).toBe(expected);
  });
});

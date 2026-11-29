import { PaymentError } from './errors';

/**
 * Amounts are always passed to this library as integers in the minor unit
 * (kuruş for TRY, cents for USD/EUR). Floating point money is a classic source
 * of off-by-one-kuruş bugs, so conversion happens only at the provider edge.
 */
export function assertMinorUnits(amount: number, field = 'amount'): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new PaymentError(
      'INVALID_AMOUNT',
      `${field} must be a positive integer in minor units (e.g. 15050 for 150.50 TRY), got ${amount}`,
    );
  }
}

/** 15050 -> "150.50" */
export function toDecimalString(minor: number): string {
  assertMinorUnits(minor);
  const major = Math.floor(minor / 100);
  const rest = (minor % 100).toString().padStart(2, '0');
  return `${major}.${rest}`;
}

/**
 * iyzico expects prices as decimal strings without trailing zeros
 * ("150.5", "150", "150.25").
 */
export function toIyzicoPrice(minor: number): string {
  const fixed = toDecimalString(minor);
  return fixed.replace(/\.?0+$/, '');
}

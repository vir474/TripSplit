import { CalculationError } from "./errors.js";

/**
 * Every amount is a whole number of the currency's smallest unit (cents for
 * USD, yen for JPY). 12.50 USD is 1250.
 */
export type Amount = number;

/** Keeps group totals far below the point where numbers stop being exact. */
export const MAX_AMOUNT: Amount = 1_000_000_000_000;

export function assertPositiveAmount(amount: Amount, label: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    throw new CalculationError(
      `${label} must be a whole number of cents from 1 to ${MAX_AMOUNT}, got ${amount}`,
    );
  }
}

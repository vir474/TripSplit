/** Thrown when an expense, split or payment breaks one of the money rules. */
export class CalculationError extends Error {
  override name = "CalculationError";
}

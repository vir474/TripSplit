import { CalculationError } from "./errors.js";
import { assertPositiveAmount, type Amount } from "./money.js";

/** Percentages are in hundredths of a percent, so 33.33% is 3333. */
export const FULL_PERCENTAGE = 10_000;

export type Split =
  | { type: "equal"; memberIds: string[] }
  | { type: "shares"; members: { memberId: string; shares: number }[] }
  | { type: "exact"; members: { memberId: string; amount: Amount }[] }
  | { type: "percentage"; members: { memberId: string; percentage: number }[] };

/** What one person owes towards an expense. */
export interface ExpensePart {
  memberId: string;
  amount: Amount;
}

export interface MemberShares {
  id: string;
  /** The member's group shares: a whole number, 1 or more. */
  shares: number;
}

/**
 * The split a new expense starts with: the group shares of the people in it.
 * Store the shares with the expense, so later changes to the group's shares
 * leave it alone.
 */
export function splitFromGroupShares(
  groupMembers: readonly MemberShares[],
  participantIds: readonly string[],
): Split {
  const sharesById = new Map(groupMembers.map((m) => [m.id, m.shares]));
  return {
    type: "shares",
    members: participantIds.map((memberId) => {
      const shares = sharesById.get(memberId);
      if (shares === undefined) {
        throw new CalculationError(`${memberId} is not in the group`);
      }
      return { memberId, shares };
    }),
  };
}

/**
 * Works out what each person in the expense owes. The parts always add up to
 * `amount`.
 *
 * `memberOrder` lists every member of the group in its fixed order. Spare
 * cents go out one at a time in that order, whatever order the split is in,
 * and the parts come back in that order too.
 */
export function splitExpense(
  amount: Amount,
  split: Split,
  memberOrder: readonly string[],
): ExpensePart[] {
  assertPositiveAmount(amount, "Expense amount");

  switch (split.type) {
    case "equal":
      return splitByWeight(
        amount,
        inMemberOrder(split.memberIds.map((id) => [id, 1]), memberOrder),
      );

    case "shares": {
      const shares = inMemberOrder(
        split.members.map((m) => [m.memberId, m.shares]),
        memberOrder,
      );
      for (const [memberId, count] of shares) {
        assertWholeNumber(count, 1, `Shares for ${memberId}`);
      }
      return splitByWeight(amount, shares);
    }

    case "percentage": {
      const percentages = inMemberOrder(
        split.members.map((m) => [m.memberId, m.percentage]),
        memberOrder,
      );
      assertAddsUp(percentages, FULL_PERCENTAGE, "Percentages");
      return splitByWeight(amount, percentages);
    }

    case "exact": {
      const amounts = inMemberOrder(
        split.members.map((m) => [m.memberId, m.amount]),
        memberOrder,
      );
      assertAddsUp(amounts, amount, "Exact amounts");
      return amounts.map(([memberId, part]) => ({ memberId, amount: part }));
    }
  }
}

type Entry = [memberId: string, value: number];

function splitByWeight(amount: Amount, weights: Entry[]): ExpensePart[] {
  // BigInt, because amount * weight can be too large for an exact number.
  const total = weights.reduce((sum, [, weight]) => sum + BigInt(weight), 0n);
  const parts = weights.map(([memberId, weight]) => ({
    memberId,
    amount: Number((BigInt(amount) * BigInt(weight)) / total),
  }));

  // Rounding down leaves fewer spare cents than there are people who owe
  // something, so one pass is enough. Someone at 0% never gets one.
  let spare = amount - parts.reduce((sum, part) => sum + part.amount, 0);
  parts.forEach((part, i) => {
    if (spare > 0 && weights[i]![1] > 0) {
      part.amount += 1;
      spare -= 1;
    }
  });
  return parts;
}

function inMemberOrder(entries: Entry[], memberOrder: readonly string[]): Entry[] {
  if (entries.length === 0) {
    throw new CalculationError("An expense needs at least one person to share it");
  }
  const values = new Map(entries);
  if (values.size !== entries.length) {
    throw new CalculationError("The same person is in the split more than once");
  }
  const ordered = memberOrder
    .filter((id) => values.has(id))
    .map((id): Entry => [id, values.get(id)!]);
  if (ordered.length !== entries.length) {
    throw new CalculationError("Everyone in the split must be in the group");
  }
  return ordered;
}

function assertAddsUp(entries: Entry[], expected: number, label: string): void {
  let total = 0;
  for (const [memberId, value] of entries) {
    assertWholeNumber(value, 0, `${label}: the value for ${memberId}`);
    total += value;
  }
  if (total !== expected) {
    throw new CalculationError(`${label} add up to ${total}, not ${expected}`);
  }
}

function assertWholeNumber(value: number, min: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new CalculationError(
      `${label} must be a whole number, ${min} or more, got ${value}`,
    );
  }
}

import { CalculationError } from "./errors.js";
import { assertPositiveAmount, type Amount } from "./money.js";
import type { ExpensePart } from "./split.js";

export interface Expense {
  paidBy: string;
  amount: Amount;
  parts: readonly ExpensePart[];
}

/** Money one member has given another outside the app, or should give. */
export interface Payment {
  from: string;
  to: string;
  amount: Amount;
}

export interface Ledger {
  /** Every member of the group, in its fixed order. */
  memberIds: readonly string[];
  expenses: readonly Expense[];
  /** Repayments already made. */
  payments: readonly Payment[];
}

export interface Balance {
  memberId: string;
  /** Above zero: the group owes them. Below zero: they owe the group. */
  amount: Amount;
}

/**
 * Each member's balance: what they paid, minus their part of each expense,
 * plus repayments sent, minus repayments received. Always adds up to zero.
 */
export function calculateBalances(ledger: Ledger): Balance[] {
  const totals = new Map(ledger.memberIds.map((id) => [id, 0]));
  for (const { from, to, amount } of debts(ledger)) {
    totals.set(from, totals.get(from)! - amount);
    totals.set(to, totals.get(to)! + amount);
  }
  return [...totals].map(([memberId, amount]) => ({ memberId, amount }));
}

/**
 * The list of who should pay whom. Making every payment on it brings every
 * balance to zero, with simplify debts on or off.
 */
export function whoPaysWhom(ledger: Ledger, simplifyDebts: boolean): Payment[] {
  return simplifyDebts
    ? simplifiedPayments(calculateBalances(ledger))
    : directPayments(ledger);
}

/**
 * Simplify debts on: whoever owes most pays whoever is owed most, until
 * everyone is settled. Each payment settles at least one person, so a group of
 * n needs at most n - 1. That is short, but not always the shortest possible.
 */
function simplifiedPayments(balances: Balance[]): Payment[] {
  const remaining = balances.map((balance) => ({ ...balance }));
  const payments: Payment[] = [];

  for (;;) {
    // Strict comparisons, so ties go to whoever is first in member order.
    let debtor: Balance | undefined;
    let creditor: Balance | undefined;
    for (const balance of remaining) {
      if (balance.amount < (debtor?.amount ?? 0)) debtor = balance;
      if (balance.amount > (creditor?.amount ?? 0)) creditor = balance;
    }
    if (!debtor || !creditor) return payments;

    const amount = Math.min(-debtor.amount, creditor.amount);
    payments.push({ from: debtor.memberId, to: creditor.memberId, amount });
    debtor.amount += amount;
    creditor.amount -= amount;
  }
}

/**
 * Simplify debts off: each person repays whoever paid for them. Debts between
 * the same two people are netted, and payments between them count too.
 */
function directPayments(ledger: Ledger): Payment[] {
  const owed = new Map(
    ledger.memberIds.map((id) => [id, new Map<string, Amount>()]),
  );
  for (const { from, to, amount } of debts(ledger)) {
    const row = owed.get(from)!;
    row.set(to, (row.get(to) ?? 0) + amount);
  }

  const payments: Payment[] = [];
  for (const from of ledger.memberIds) {
    for (const to of ledger.memberIds) {
      const amount =
        (owed.get(from)!.get(to) ?? 0) - (owed.get(to)!.get(from) ?? 0);
      if (from !== to && amount > 0) payments.push({ from, to, amount });
    }
  }
  return payments;
}

/**
 * Checks the ledger and turns it into debts between two people: sharing an
 * expense puts you in debt to its payer, and repaying someone puts them in
 * debt to you, which cancels out what you owed.
 */
function debts(ledger: Ledger): Payment[] {
  const members = new Set(ledger.memberIds);
  if (members.size !== ledger.memberIds.length) {
    throw new CalculationError("The same person is in the group more than once");
  }
  const assertMember = (id: string) => {
    if (!members.has(id)) throw new CalculationError(`${id} is not in the group`);
  };

  const result: Payment[] = [];
  for (const expense of ledger.expenses) {
    assertPositiveAmount(expense.amount, "Expense amount");
    assertMember(expense.paidBy);
    let total = 0;
    for (const part of expense.parts) {
      assertMember(part.memberId);
      if (!Number.isSafeInteger(part.amount) || part.amount < 0) {
        throw new CalculationError(
          `The part for ${part.memberId} must be a whole number, 0 or more, got ${part.amount}`,
        );
      }
      total += part.amount;
      if (part.memberId !== expense.paidBy) {
        result.push({ from: part.memberId, to: expense.paidBy, amount: part.amount });
      }
    }
    if (total !== expense.amount) {
      throw new CalculationError(
        `Expense parts add up to ${total}, not ${expense.amount}`,
      );
    }
  }

  for (const payment of ledger.payments) {
    assertPositiveAmount(payment.amount, "Payment amount");
    assertMember(payment.from);
    assertMember(payment.to);
    if (payment.from === payment.to) {
      throw new CalculationError("A payment must be between two different people");
    }
    result.push({ from: payment.to, to: payment.from, amount: payment.amount });
  }
  return result;
}

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CalculationError,
  calculateBalances,
  splitExpense,
  whoPaysWhom,
  type Expense,
  type Ledger,
} from "../src/index.js";

const memberIds = ["asha", "ben", "chloe"];

function expense(paidBy: string, amount: number, sharedBy: string[], order = memberIds): Expense {
  return { paidBy, amount, parts: splitExpense(amount, { type: "equal", memberIds: sharedBy }, order) };
}

function balances(ledger: Ledger) {
  return Object.fromEntries(calculateBalances(ledger).map((b) => [b.memberId, b.amount]));
}

// The worked example in the MVP requirements.
const trip: Ledger = {
  memberIds,
  expenses: [
    expense("asha", 10000, memberIds),
    expense("ben", 3000, ["ben", "chloe"]),
  ],
  payments: [],
};

describe("the example in the requirements", () => {
  it("gives the balances", () => {
    expect(balances(trip)).toEqual({ asha: 6666, ben: -1833, chloe: -4833 });
  });

  it("lists who pays whom with simplify debts on", () => {
    expect(whoPaysWhom(trip, true)).toEqual([
      { from: "chloe", to: "asha", amount: 4833 },
      { from: "ben", to: "asha", amount: 1833 },
    ]);
  });

  it("lists who pays whom with simplify debts off", () => {
    expect(whoPaysWhom(trip, false)).toEqual([
      { from: "ben", to: "asha", amount: 3333 },
      { from: "chloe", to: "asha", amount: 3333 },
      { from: "chloe", to: "ben", amount: 1500 },
    ]);
  });
});

describe("repayments", () => {
  it("counts a partial payment", () => {
    const ledger = { ...trip, payments: [{ from: "ben", to: "asha", amount: 1000 }] };
    expect(balances(ledger)).toEqual({ asha: 5666, ben: -833, chloe: -4833 });
    expect(whoPaysWhom(ledger, false)).toContainEqual({ from: "ben", to: "asha", amount: 2333 });
  });

  it("turns an overpayment into a debt the other way", () => {
    const ledger = { ...trip, payments: [{ from: "ben", to: "asha", amount: 4000 }] };
    expect(whoPaysWhom(ledger, false)).toContainEqual({ from: "asha", to: "ben", amount: 667 });
  });
});

describe("netting", () => {
  it("nets debts between the same two people", () => {
    const ledger: Ledger = {
      memberIds,
      expenses: [expense("asha", 1000, ["asha", "ben"]), expense("ben", 600, ["asha", "ben"])],
      payments: [],
    };
    expect(whoPaysWhom(ledger, false)).toEqual([{ from: "ben", to: "asha", amount: 200 }]);
  });

  it("owes nothing for an expense only the payer shares", () => {
    const ledger: Ledger = { memberIds, expenses: [expense("asha", 1000, ["asha"])], payments: [] };
    expect(balances(ledger)).toEqual({ asha: 0, ben: 0, chloe: 0 });
    expect(whoPaysWhom(ledger, false)).toEqual([]);
    expect(whoPaysWhom(ledger, true)).toEqual([]);
  });
});

describe("debts that run in a circle, with simplify debts off", () => {
  const chain: Ledger = {
    memberIds,
    expenses: [expense("ben", 1000, ["asha"]), expense("chloe", 1000, ["ben"])],
    payments: [],
  };

  it("lists nothing after a group settled up with the switch on", () => {
    const settled = { ...chain, payments: whoPaysWhom(chain, true) };
    expect(settled.payments).toEqual([{ from: "asha", to: "chloe", amount: 1000 }]);
    expect(whoPaysWhom(settled, false)).toEqual([]);
  });

  it("keeps what is left over when the debts differ", () => {
    const ledger = { ...chain, expenses: [...chain.expenses, expense("asha", 400, ["chloe"])] };
    expect(whoPaysWhom(ledger, false)).toEqual([
      { from: "asha", to: "ben", amount: 600 },
      { from: "ben", to: "chloe", amount: 600 },
    ]);
  });

  it("leaves a chain that isn't a circle alone", () => {
    expect(whoPaysWhom(chain, false)).toEqual([
      { from: "asha", to: "ben", amount: 1000 },
      { from: "ben", to: "chloe", amount: 1000 },
    ]);
  });
});

describe("invalid ledgers", () => {
  const base: Ledger = { memberIds, expenses: [], payments: [] };
  const part = (memberId: string, amount: number) => ({ memberId, amount });

  it.each<[string, Ledger]>([
    ["parts that miss the total", { ...base, expenses: [{ paidBy: "asha", amount: 100, parts: [part("ben", 99)] }] }],
    ["a negative part", { ...base, expenses: [{ paidBy: "asha", amount: 100, parts: [part("ben", 101), part("chloe", -1)] }] }],
    ["an unknown payer", { ...base, expenses: [{ paidBy: "dev", amount: 100, parts: [part("ben", 100)] }] }],
    ["an unknown person in the parts", { ...base, expenses: [{ paidBy: "asha", amount: 100, parts: [part("dev", 100)] }] }],
    ["a payment to yourself", { ...base, payments: [{ from: "ben", to: "ben", amount: 100 }] }],
    ["a payment of zero", { ...base, payments: [{ from: "ben", to: "asha", amount: 0 }] }],
    ["a repeated member", { ...base, memberIds: ["asha", "asha"] }],
  ])("rejects %s", (_name, ledger) => {
    expect(() => calculateBalances(ledger)).toThrow(CalculationError);
  });
});

describe("any group", () => {
  const ledgers = fc.integer({ min: 2, max: 20 }).chain((size) => {
    const ids = Array.from({ length: size }, (_, i) => `m${i}`);
    const member = fc.constantFrom(...ids);
    const amount = fc.integer({ min: 1, max: 1_000_000 });
    return fc.record({
      memberIds: fc.constant(ids),
      expenses: fc.array(
        fc
          .tuple(member, amount, fc.uniqueArray(member, { minLength: 1 }))
          .map(([paidBy, total, sharedBy]) => expense(paidBy, total, sharedBy, ids)),
        { maxLength: 30 },
      ),
      payments: fc.array(
        fc.record({ from: member, to: member, amount }).filter((p) => p.from !== p.to),
        { maxLength: 10 },
      ),
    });
  });

  it("matches the balance rule and adds up to zero", () => {
    fc.assert(
      fc.property(ledgers, (ledger) => {
        const result = calculateBalances(ledger);
        expect(result.reduce((sum, b) => sum + b.amount, 0)).toBe(0);
        const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
        for (const { memberId: id, amount } of result) {
          const paid = sum(ledger.expenses.filter((e) => e.paidBy === id).map((e) => e.amount));
          const part = sum(
            ledger.expenses.flatMap((e) => e.parts.filter((p) => p.memberId === id).map((p) => p.amount)),
          );
          const sent = sum(ledger.payments.filter((p) => p.from === id).map((p) => p.amount));
          const received = sum(ledger.payments.filter((p) => p.to === id).map((p) => p.amount));
          expect(amount).toBe(paid - part + sent - received);
        }
      }),
    );
  });

  it.each([true, false])("is settled by the list (simplify debts: %s)", (simplify) => {
    fc.assert(
      fc.property(ledgers, (ledger) => {
        const list = whoPaysWhom(ledger, simplify);
        const settled = { ...ledger, payments: [...ledger.payments, ...list] };
        expect(calculateBalances(settled).every((b) => b.amount === 0)).toBe(true);
        expect(whoPaysWhom(settled, true)).toEqual([]);
        expect(whoPaysWhom(settled, false)).toEqual([]);
        if (simplify) expect(list.length).toBeLessThan(ledger.memberIds.length);
      }),
    );
  });
});

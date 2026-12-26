import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CalculationError,
  MAX_AMOUNT,
  splitExpense,
  splitFromGroupShares,
  type Split,
} from "../src/index.js";

const order = ["asha", "ben", "chloe"];

function amounts(amount: number, split: Split, memberOrder = order) {
  return Object.fromEntries(
    splitExpense(amount, split, memberOrder).map((p) => [p.memberId, p.amount]),
  );
}

describe("equal split", () => {
  it("gives the spare cent to the first member", () => {
    expect(amounts(10000, { type: "equal", memberIds: order })).toEqual({
      asha: 3334, ben: 3333, chloe: 3333,
    });
  });

  it("gives out several spare cents one at a time", () => {
    expect(amounts(10001, { type: "equal", memberIds: order })).toEqual({
      asha: 3334, ben: 3334, chloe: 3333,
    });
  });

  it("uses the group's order, not the order people were picked in", () => {
    const split: Split = { type: "equal", memberIds: ["chloe", "asha", "ben"] };
    expect(splitExpense(10000, split, order)).toEqual([
      { memberId: "asha", amount: 3334 },
      { memberId: "ben", amount: 3333 },
      { memberId: "chloe", amount: 3333 },
    ]);
  });

  it("handles fewer cents than people", () => {
    expect(amounts(1, { type: "equal", memberIds: order })).toEqual({
      asha: 1, ben: 0, chloe: 0,
    });
  });
});

describe("split by shares", () => {
  const group = [
    { id: "asha", shares: 2 },
    { id: "ben", shares: 1 },
    { id: "chloe", shares: 1 },
  ];

  it("fills in the group's shares (hotel example)", () => {
    expect(amounts(12000, splitFromGroupShares(group, order))).toEqual({
      asha: 6000, ben: 3000, chloe: 3000,
    });
  });

  it("leaves out people who aren't in the expense (lunch example)", () => {
    expect(amounts(4500, splitFromGroupShares(group, ["asha", "ben"]))).toEqual({
      asha: 3000, ben: 1500,
    });
  });

  it("splits equally when everyone has 1 share", () => {
    const ones = order.map((id) => ({ id, shares: 1 }));
    expect(amounts(10000, splitFromGroupShares(ones, order))).toEqual(
      amounts(10000, { type: "equal", memberIds: order }),
    );
  });

  it("stays exact when amount times shares is huge", () => {
    const split: Split = {
      type: "shares",
      members: [
        { memberId: "asha", shares: 999_999_999 },
        { memberId: "ben", shares: 1_000_000_000 },
      ],
    };
    const result = amounts(MAX_AMOUNT, split);
    expect(result).toEqual({ asha: 499_999_999_750, ben: 500_000_000_250 });
  });

  it.each([0, -1, 1.5, NaN])("rejects %s shares", (shares) => {
    const split: Split = { type: "shares", members: [{ memberId: "asha", shares }] };
    expect(() => splitExpense(100, split, order)).toThrow(CalculationError);
  });

  it("rejects someone outside the group", () => {
    expect(() => splitFromGroupShares(group, ["dev"])).toThrow(CalculationError);
  });
});

describe("split by exact amounts", () => {
  const exact = (asha: number, ben: number): Split => ({
    type: "exact",
    members: [
      { memberId: "asha", amount: asha },
      { memberId: "ben", amount: ben },
    ],
  });

  it("keeps the amounts", () => {
    expect(amounts(1000, exact(725, 275))).toEqual({ asha: 725, ben: 275 });
  });

  it.each([[725, 274], [725, 276], [1100, -100], [999.5, 0.5]])(
    "rejects %s and %s for a total of 1000",
    (a, b) => {
      expect(() => splitExpense(1000, exact(a, b), order)).toThrow(CalculationError);
    },
  );
});

describe("split by percentage", () => {
  const percent = (...values: number[]): Split => ({
    type: "percentage",
    members: values.map((percentage, i) => ({ memberId: order[i]!, percentage })),
  });

  it("splits by percentage and gives out spare cents", () => {
    expect(amounts(1001, percent(5000, 2500, 2500))).toEqual({
      asha: 501, ben: 250, chloe: 250,
    });
  });

  it("never gives a spare cent to someone at 0%", () => {
    expect(amounts(101, percent(0, 5000, 5000))).toEqual({ asha: 0, ben: 51, chloe: 50 });
  });

  it.each([[[3333, 3333, 3333]], [[5000, 5000, 1]], [[11000, -1000]]])(
    "rejects %s",
    (values) => {
      expect(() => splitExpense(1000, percent(...values), order)).toThrow(CalculationError);
    },
  );
});

describe("every split", () => {
  it.each([0, -100, 10.5, NaN, Infinity, MAX_AMOUNT + 1])("rejects an amount of %s", (amount) => {
    expect(() => splitExpense(amount, { type: "equal", memberIds: order }, order)).toThrow(
      CalculationError,
    );
  });

  it.each([[[]], [["asha", "asha"]], [["asha", "dev"]]])("rejects the people %j", (memberIds) => {
    expect(() => splitExpense(100, { type: "equal", memberIds }, order)).toThrow(CalculationError);
  });

  it("adds up to the total, within a cent of each fair part", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_AMOUNT }),
        fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 20 }),
        (amount, shares) => {
          const ids = shares.map((_, i) => `m${i}`);
          const split: Split = {
            type: "shares",
            members: shares.map((s, i) => ({ memberId: ids[i]!, shares: s })),
          };
          const parts = splitExpense(amount, split, ids);
          const total = BigInt(shares.reduce((a, b) => a + b, 0));
          expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBe(amount);
          parts.forEach((p, i) => {
            const difference = BigInt(p.amount) * total - BigInt(amount) * BigInt(shares[i]!);
            expect(difference > -total && difference <= total).toBe(true);
          });
        },
      ),
    );
  });
});

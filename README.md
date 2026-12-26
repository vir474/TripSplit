# TripSplit

A mobile-friendly web app for sharing trip and household expenses. The stack is
Node.js, Express, PostgreSQL and React, all in TypeScript.

This README is the development guide. Update it in the same pull request as any
change to the setup, commands, structure or rules described here.

## What exists today

| Part | Status |
| --- | --- |
| Splitting and balance calculations | Built, in `packages/calculations` |
| Google sign-in, groups and invite links | Not started |
| Expenses, settling up and history | Not started |
| Trip planner | Not started |

There is no server, database or web app to run yet.

## Getting started

You need Node.js 22.12 or later.

```sh
git clone https://github.com/vir474/tripsplit.git
cd tripsplit
npm install
npm test
```

## Commands

Run these from the top folder. They cover every package.

| Command | What it does |
| --- | --- |
| `npm test` | Runs all the tests once |
| `npm run typecheck` | Checks the types without building |
| `npm run build` | Compiles each package into its `dist` folder |

To rerun the tests as you edit:

```sh
cd packages/calculations
npx vitest
```

## Structure

The repository uses npm workspaces: each folder in `packages` is its own package.

```
packages/
  calculations/     Money calculations, with no runtime dependencies
    src/
      split.ts      Splits an expense between people
      balances.ts   Balances, and who should pay whom
      money.ts      Amount type and limits
      errors.ts     CalculationError, thrown when a money rule is broken
    test/
tsconfig.base.json  TypeScript settings every package extends
```

## Using the calculations

The backend and the web app should both use this package, so they always agree.
Run `npm run build` before importing it from another package.

```ts
import {
  calculateBalances,
  splitExpense,
  splitFromGroupShares,
  whoPaysWhom,
} from "@tripsplit/calculations";

const memberIds = ["asha", "ben", "chloe"];
const groupShares = [
  { id: "asha", shares: 2 },
  { id: "ben", shares: 1 },
  { id: "chloe", shares: 1 },
];

// A 120.00 hotel paid by Asha, split by the group's shares.
const parts = splitExpense(12000, splitFromGroupShares(groupShares, memberIds), memberIds);
// asha 6000, ben 3000, chloe 3000

const ledger = {
  memberIds,
  expenses: [{ paidBy: "asha", amount: 12000, parts }],
  payments: [],
};

calculateBalances(ledger); // asha 6000, ben -3000, chloe -3000
whoPaysWhom(ledger, true); // ben pays asha 3000, chloe pays asha 3000
```

An expense can be split in four ways: `equal`, `shares`, `exact` and
`percentage`. Percentages are in hundredths of a percent, so 33.33% is `3333`.

## Money rules

- Amounts are whole numbers of the currency's smallest unit. 12.50 USD is `1250`.
- The parts of an expense always add up to its total. Spare cents go out one at
  a time in the group's fixed member order, so always pass members in the same
  order.
- Balances in a group always add up to zero. Work them out from the expenses and
  payments rather than storing them.
- Save the shares used with each expense. Changing the group's shares affects
  only new expenses.
- The simplify debts switch changes who pays whom, never anyone's balance. When
  it is off, debts that run in a circle cancel out.

## Making a change

1. Create a branch from `main`.
2. Make the change and add tests for it. Any new money rule needs one.
3. Run `npm run typecheck` and `npm test`.
4. Update this README if the change affects it.
5. Open a pull request into `main`.

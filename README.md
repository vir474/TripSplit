# TripSplit

A mobile-friendly web app for sharing trip and household expenses. The stack is
Node.js, Express, PostgreSQL and React, all in TypeScript.

This README is the development guide. Update it in the same pull request as any
change to the setup, commands, structure or rules described here.

## What exists today

| Part | Status |
| --- | --- |
| Splitting and balance calculations | Built, in `packages/calculations` |
| Google sign-in, groups and invite links | Backend built, in `packages/server`. No screens yet |
| Expenses, group shares, leaving or removing someone | Backend built. No screens yet |
| Balances, settling up and history | Changes are recorded for the history. Nothing shows them yet |
| Trip planner | Not started |
| Web app | Not started |

## Getting started

You need Node.js 22.12 or later, and Docker for the database. You can use your
own PostgreSQL 16 instead of Docker.

```sh
git clone https://github.com/vir474/tripsplit.git
cd tripsplit
npm install
docker compose up -d
npm test
```

The tests need the database but not Google. They create a temporary database and
delete it afterwards. To use another PostgreSQL server, set `TEST_DATABASE_URL`
to a user that may create databases.

### Set up Google sign-in

The server needs its own client ID and secret from Google.

1. Create a project in the [Google Cloud console](https://console.cloud.google.com/).
2. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
   and fill in the app name and contact email. Choose **External** as the audience.
3. On the [Clients](https://console.cloud.google.com/auth/clients) page, create a
   client of type **Web application**. Under **Authorized redirect URIs**, add
   exactly `http://localhost:3000/auth/google/callback`.
4. Copy the client ID and secret straight away, because Google shows the secret
   only once.
5. Run `cp packages/server/.env.example packages/server/.env` and paste both into
   the new file. Git ignores it. Never commit the secret: this repository is public.

The app asks Google only for a name and email address, so it needs no list of
test users.

### Run the server

```sh
npm run dev
```

It creates or updates the database tables when it starts. To check sign-in, open
<http://localhost:3000/auth/google?returnTo=/api/me>. After you choose a Google
account you should see your name and email address as JSON.

Until the web app exists, other pages, including invite links, show "Not found".

## Commands

Run these from the top folder. They cover every package.

| Command | What it does |
| --- | --- |
| `npm test` | Runs all the tests once |
| `npm run typecheck` | Checks the types without building |
| `npm run build` | Compiles each package into its `dist` folder |
| `npm run dev` | Runs the server, and restarts it when you edit the code |
| `npm start` | Runs the compiled server. Run `npm run build` first |

To rerun the tests as you edit:

```sh
cd packages/calculations   # or packages/server
npx vitest
```

The server uses the compiled calculations. The commands in the table compile them
first where needed. After changing the calculations, run
`npm run build:calculations` before running the server's tests this way.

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
  server/           The API: Express and PostgreSQL
    migrations/     Database changes, run in order of file name
    src/
      main.ts         Starts the server
      app.ts          Puts the routes together
      auth-routes.ts  Sign-in and sign-out addresses
      google.ts       Talks to Google
      sessions.ts     Keeps people signed in
      accounts.ts     The signed-in person's own account
      groups.ts       Groups, members and invite links
      expenses.ts     Expenses and how they are split
      balances.ts     Works out balances from the saved expenses
      membership.ts   Checks who is in a group, and locks it for changes
      history.ts      Records who changed what
    test/           Runs the whole server, with a stand-in for Google
compose.yaml        The database for local development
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

## API

Everything under `/api` needs a signed-in person and uses JSON. Errors look like
`{ "error": { "code": "name_taken", "message": "..." } }`. The message can be
shown to the user.

| Request | What it does |
| --- | --- |
| `GET /auth/google?returnTo=/path` | Sends the browser to Google, then back to `returnTo` |
| `POST /auth/sign-out` | Signs out |
| `GET /api/me` | Your id, email and display name |
| `PATCH /api/me` | Changes `displayName`, used for groups you make or join later |
| `DELETE /api/me` | Deletes your account |
| `GET /api/groups` | Your groups |
| `POST /api/groups` | Makes a group from `name` and `currency` |
| `GET /api/groups/:id` | The group, its members and its invite link |
| `PATCH /api/groups/:id` | Changes `name` |
| `POST /api/groups/:id/members` | Adds someone by `displayName` |
| `PATCH /api/groups/:id/members/:memberId` | Changes a member's `displayName`, `shares` or both |
| `DELETE /api/groups/:id/members/:memberId` | Leaves the group, or removes someone else |
| `POST /api/groups/:id/invite-link` | Replaces the invite link, so the old one stops working |
| `GET /api/invites/:token` | The group's name, and the names nobody has taken yet |
| `POST /api/invites/:token/join` | Joins as an existing `memberId`, or as someone new with an optional `displayName` |
| `GET /api/groups/:id/expenses` | The group's expenses, newest first |
| `POST /api/groups/:id/expenses` | Adds an expense. Without a `split`, it uses the group's shares |
| `GET /api/groups/:id/expenses/:expenseId` | One expense |
| `PUT /api/groups/:id/expenses/:expenseId` | Replaces the whole expense, including its `split` |
| `DELETE /api/groups/:id/expenses/:expenseId` | Deletes an expense |

An expense looks like this. The other splits are `equal` with `memberIds`, `exact`
with an `amount` for each member, and `percentage` with a `percentage` for each.

```json
{
  "description": "Hotel",
  "amount": 12000,
  "date": "2026-01-31",
  "paidBy": "1",
  "split": {
    "type": "shares",
    "members": [{ "memberId": "1", "shares": 2 }, { "memberId": "2", "shares": 1 }]
  }
}
```

Replies add the expense's `id` and its `parts`, which are what each person owes.

If sign-in doesn't work, the browser goes to `/?signInError=` followed by
`cancelled`, `expired` or `failed`. The server's log has the reason for `failed`.

## Account and group rules

- People are recognised by Google's permanent id, never by email address, which
  can change.
- Only members can see a group. Everyone else gets "not found".
- Anyone with the invite link can join, and can take any name that nobody has
  taken yet.
- Names in a group are unique, ignoring capitals. Any member can change the name
  of someone who hasn't joined. After that, only that person can.
- Deleting an account keeps the person's name in their groups, no longer linked
  to them. A group with no joined members left is deleted.
- Any member can add, change or delete any expense, and change anyone's shares.
- Any member can leave, or remove someone else, once that person's balance is
  zero. Their name stays on past expenses, listed under `formerMembers`, and can
  be used again. If they come back, they join as someone new.
- Someone who has left can't be added to an expense. Changing or deleting an old
  expense is refused if it would give them a balance again.
- When the last joined member leaves, the group is deleted.
- Sign-in lasts 30 days.

Every change to a group, its members or its expenses must call `lockGroup` first
and `recordHistory` in the same transaction.

## Design language

The design is travel themed. Each element of the app has its own shape, colour and
animation, so people can tell them apart without reading. This applies to every
screen, on web and phone. No screens use it yet.

| Element | Shape | Colour | Icon on it | Animation |
| --- | --- | --- | --- | --- |
| Trip (a group) | Luggage tag | Sea teal `#057176` | White | Swings |
| Person | Round passport stamp | Bougainvillea pink `#ca358b` | White | Stamps down |
| Expense | Torn receipt | Sunset orange `#ef7926` | Dark | Prints out |
| Shares | Postage stamp | Stamp red `#a20519` | White | Tears off |
| Balance | Dial | The owe and owed colours | White needle | Needle settles |
| Payment | Boarding pass | Gold `#fdca3a` | Dark | Takes off |
| Stay | Arched doorway | Night blue `#01435f` | White | Door opens |
| Activity | Map pin | Palm green `#37c695` | Dark | Drops in |
| Driving time | Road | Road grey `#819798` | Dark | Drives in |

White is `#ffffff` and dark is `#14201f`. Amounts have their own text colours:

| Amount | Light mode | Dark mode |
| --- | --- | --- |
| You owe | `#a54b00` | `#fe9b61` |
| You are owed | `#076b6f` | `#17d0d8` |

The palette is called Lagoon. It is split complementary: teal is the main colour,
and orange and pink sit on either side of its opposite on the colour wheel. Places
are mostly cool colours, money is warm and people are pink.

- **Never rely on colour alone.** Every element keeps its own shape and icon, and
  amounts always come with words or a sign.
- **60-30-10:** about 60% neutral background, 30% teal and 10% accents.
- **Red is not for payments.** It would make them look like errors.
- **Animations have a meaning.** One plays when its element is added or changed,
  never in a loop. All of them stop for people who turn motion off.
- **History has no look of its own.** Each entry shows the element that changed.
- **A new element** needs its own shape, colour and animation. Check that its colour
  stands out from the others for people who are colour-blind, and that its icon is
  easy to see.

## Changing the database

Add a file to `packages/server/migrations` with the next number, such as
`003_payments.sql`. Never edit one that is already on `main`, because databases
that have run it won't run it again.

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

# TripSplit

A mobile-friendly web app, similar to Splitwise, for sharing trip and household
expenses. It also has a simple trip planner. The MVP is ready when a group of
friends can run a whole trip on it without a spreadsheet.

Setup, commands, code structure and what is built so far are in the README:

@README.md

This file holds what the code can't show: the MVP requirements and the decisions
behind them. When the owner makes or changes a decision, update this file.

## Working rules

- **Don't build the web app yet.** The owner asked for backend work only for now.
  Wait for their go-ahead before starting on screens.
- Update `README.md` in the same pull request as any change to setup, commands,
  structure or money rules, including its "What exists today" table.
- Branch from `main` and open pull requests into `main`. Name `main` explicitly,
  because GitHub's default branch may still be an older `claude/` branch.
- This repository was public when this file was written. Keep secrets and
  personal details out of it.

## Decided by the owner

- A mobile-friendly web app comes first, not a phone app.
- The phone apps come later and will be separate native apps, not the web app in a
  wrapper. The web and phone apps share one design language.
- **Always keep the elements theory.** The design is travel themed. Each element of
  the app, such as an expense or a stay, has its own shape, animation and colour,
  so people can tell them apart instinctively. Every screen, on web and phone,
  follows this, and any new element gets its own set too.
- The palette is Lagoon, a split-complementary colour scheme. The README's "Design
  language" lists the chosen shapes, colours and animations. The owner may change
  individual picks later, but not the theory.
- The stack is Node.js, Express, PostgreSQL and React, all in TypeScript. No
  Supabase: the owner wants something basic, even if we build sign-in ourselves.
- Google is the only way to sign in for the MVP.
- Each group has a switch to turn simplify debts on or off.
- Expenses can be split by number of shares. Each person's shares can also be set
  once for the group, and new expenses use them automatically.
- The MVP includes a simple trip planner: each day's activities, with their
  commute time from the stay. Approximate driving times are enough.

## Assumed, not confirmed

These are Claude's suggestions. Follow them for now, but don't present them as the
owner's decisions. Ask before building something that would be hard to change if
one is wrong.

**Product**

- Groups have 2 to 20 people, either friends on a trip or flatmates.
- Each group has one currency, chosen when it is created.
- People pay each other outside the app and record the payment here.
- There is a small trial with one real group before any public launch.
- There is no daily limit on expenses.

**Shares and debts**

- Everyone starts with 1 share. Shares are whole numbers, 1 or more.
- Changing the group's shares affects only new expenses.
- Simplify debts is on by default, and any member can change it.
- With simplify debts off, debts that run in a circle cancel out, so a settled
  group sees an empty list.

**Accounts and groups**

- Anyone with the invite link can join as any name nobody has taken yet.
- Names are unique within a group. The name of someone who has left can be reused.
- Any member can remove any other member whose balance is zero. Someone who comes
  back joins as a new person.
- An old expense can't be changed in a way that gives someone who has left a
  balance again.
- Deleting an account keeps the person's name in shared groups. A group with no
  joined members left is deleted.

**Design**

- The component library is HeroUI on the web and HeroUI Native on phones, both with
  Tailwind. Try it on one real screen before committing to it.
- The typeface is Overpass, which is based on road sign lettering.

**Driving times**

- The service is TomTom, on its free plan. Before building, check whether its
  terms allow saving places and driving times, and what happens when a free limit
  is reached.

## MVP requirements

Some details below are also Claude's proposals; the list above has the ones to
check. This is the target, not what exists. See the README for what is built.

| Feature | What the user can do | Done when |
| --- | --- | --- |
| 1. Account | Sign up and sign in with Google, sign out, set a display name, delete the account | A returning user sees the same groups on a new device |
| 2. Groups | Create a group, add people by name, share an invite link | Someone opening the link can sign in with Google, join, and take over the name already added for them |
| 3. Expenses | Add, edit or delete an expense: description, amount, date, who paid, who shares it | Every member sees the change and the new balances |
| 4. Splits | Split equally, by shares, by exact amounts or by percentage | A new expense opens with the group's shares filled in, and a split that doesn't add up to the total can't be saved |
| 5. Balances | See each person's balance and a list of who should pay whom | With simplify debts on or off, paying everything on the list brings every balance to zero |
| 6. Settle up | Record a full or partial payment between two people | The payment appears in the history and both balances update |
| 7. Trip planner | Add stays, plan activities for each day, see the driving time from the stay | Every member sees the same day-by-day plan, with a driving time on each activity whose location is set |

### Groups and expenses

- Only members can see a group's data.
- Someone can leave a group, or be removed from it, only when their balance is
  zero.
- Each group has a history of who added, changed or deleted what, including
  changes to the simplify debts switch.
- A new expense is split by the group shares of the people in it. Anyone left out
  pays nothing. The user can change the shares or the split type for that one
  expense without changing the group's shares.
- Simplify debts on: debts are combined across the group into a short list of
  payments. Off: each person owes whoever paid for them, with debts between the
  same two people netted into one amount.

The README's "Money rules" apply to all of this. Use `packages/calculations` for
the sums instead of writing them again.

### Trip planner

- It is optional. Flatmates never need to open it.
- **Trip:** a start and end date, with one list of activities per day.
- **Stay:** name, address, check-in and check-out dates. A trip can have several.
- **Activity:** name, place, day, and optionally a start time and notes. Sort by
  start time, with untimed activities last. Any member can add, change, move or
  delete one.
- **Place:** the user types a name or address and picks a match from a list.
- **Driving time:** one way, from that day's stay to the activity, filled in by
  the app and rounded to 5 minutes ("about 15 min"). On a day with two stays, the
  user picks one. Look it up again only when either location changes.
- The plan still saves when a place can't be found or the lookup fails. The user
  can type a time in instead.

### Screens, for when the web app starts

1. Sign in
2. My groups, with my balance in each, and a menu for account settings
3. Group: expenses, balances and history
4. Add or edit an expense
5. Settle up
6. Group settings: members and their shares, invite link, simplify debts switch,
   leave group
7. Trip planner: stays, and activities day by day
8. Add or edit a stay or an activity

### Left out of the MVP

- **Next in line:** several payers on one expense, recurring bills, reminders,
  receipt photos, CSV export.
- **Later:** mixed currencies, receipt scanning, spending charts, walking and
  public transit times, email and password sign-in, offline use, app store
  versions.
- **Only if needed:** moving real money inside the app.

## Build order

1. Splitting and balance calculations
2. Accounts, groups and invite links
3. Expenses, the four split types and group shares, plus leaving a group and
   removing someone
4. Balances, settle up and history
5. Trip planner
6. A trial with one real group, then fixes

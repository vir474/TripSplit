import {
  CalculationError,
  FULL_PERCENTAGE,
  MAX_AMOUNT,
  splitExpense,
  splitFromGroupShares,
  type ExpensePart,
  type Split,
} from "@tripsplit/calculations";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { readBalances, readMemberOrder } from "./balances.js";
import { inTransaction, type Database, type Queryable } from "./database.js";
import { HttpError } from "./errors.js";
import { recordHistory } from "./history.js";
import { lockGroup, requireMember } from "./membership.js";
import { userIdOf } from "./sessions.js";
import { memberIdSchema, parseId, sharesSchema } from "./validation.js";

export interface Expense {
  id: string;
  description: string;
  /** In the currency's smallest unit. */
  amount: number;
  /** A calendar date, such as 2026-01-31. */
  date: string;
  paidBy: string;
  split: Split;
  /** What each person owes, in the group's member order. */
  parts: ExpensePart[];
}

const partsOf = <T extends z.ZodRawShape>(shape: T) =>
  z.array(z.strictObject({ memberId: memberIdSchema, ...shape })).min(1);

const splitSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("equal"), memberIds: z.array(memberIdSchema).min(1) }),
  z.strictObject({ type: z.literal("shares"), members: partsOf({ shares: sharesSchema }) }),
  z.strictObject({
    type: z.literal("exact"),
    members: partsOf({ amount: z.int().min(0).max(MAX_AMOUNT) }),
  }),
  z.strictObject({
    type: z.literal("percentage"),
    members: partsOf({ percentage: z.int().min(0).max(FULL_PERCENTAGE) }),
  }),
]);

const expenseSchema = z.strictObject({
  description: z.string().trim().min(1).max(200),
  amount: z.int().min(1).max(MAX_AMOUNT),
  date: z.iso.date().refine((date) => date >= "1900-01-01", { message: "Is too long ago" }),
  paidBy: memberIdSchema,
  split: splitSchema,
});
/** Without a split, a new expense uses the group's shares. */
const newExpenseSchema = expenseSchema.partial({ split: true });

type ExpenseInput = z.infer<typeof expenseSchema>;

export function expenseRoutes(db: Database): Router {
  const router = Router();

  router.get("/groups/:groupId/expenses", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    await requireMember(db, groupId, userIdOf(res));
    res.json({ expenses: await readExpenses(db, groupId) });
  });

  router.post("/groups/:groupId/expenses", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const { split, ...rest } = newExpenseSchema.parse(req.body);
    const expense = await inTransaction(db, async (client) => {
      const actor = await lockGroup(client, groupId, userIdOf(res));
      const input = { ...rest, split: split ?? (await groupSharesSplit(client, groupId)) };
      await assertCanTakePart(client, groupId, input);
      const { rows } = await client.query<{ id: string }>(
        `insert into expenses (group_id, description, amount, date, paid_by, split_type)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [groupId, input.description, input.amount, input.date, input.paidBy, input.split.type],
      );
      const id = rows[0]!.id;
      await saveParts(client, groupId, id, input);
      const after = await readExpense(client, groupId, id);
      await recordHistory(client, groupId, actor, { action: "expense_added", details: { after } });
      return after;
    });
    res.status(201).json(expense);
  });

  router.get("/groups/:groupId/expenses/:expenseId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const expenseId = parseId(req.params.expenseId);
    await requireMember(db, groupId, userIdOf(res));
    res.json(await readExpense(db, groupId, expenseId));
  });

  /** Replaces the whole expense, so the split always matches the amount. */
  router.put("/groups/:groupId/expenses/:expenseId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const expenseId = parseId(req.params.expenseId);
    const input = expenseSchema.parse(req.body);
    const expense = await inTransaction(db, async (client) => {
      const actor = await lockGroup(client, groupId, userIdOf(res));
      const before = await readExpense(client, groupId, expenseId);
      await assertCanTakePart(client, groupId, input, before);
      await client.query(
        `update expenses
         set description = $2, amount = $3, date = $4, paid_by = $5, split_type = $6
         where id = $1`,
        [expenseId, input.description, input.amount, input.date, input.paidBy, input.split.type],
      );
      await client.query("delete from expense_parts where expense_id = $1", [expenseId]);
      await saveParts(client, groupId, expenseId, input);
      await assertLeaversStaySettled(client, groupId);
      const after = await readExpense(client, groupId, expenseId);
      await recordHistory(client, groupId, actor, {
        action: "expense_changed",
        details: { before, after },
      });
      return after;
    });
    res.json(expense);
  });

  router.delete("/groups/:groupId/expenses/:expenseId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const expenseId = parseId(req.params.expenseId);
    await inTransaction(db, async (client) => {
      const actor = await lockGroup(client, groupId, userIdOf(res));
      const before = await readExpense(client, groupId, expenseId);
      await client.query("delete from expenses where id = $1", [expenseId]);
      await assertLeaversStaySettled(client, groupId);
      await recordHistory(client, groupId, actor, {
        action: "expense_deleted",
        details: { before },
      });
    });
    res.status(204).end();
  });

  return router;
}

/** The group's expenses, newest first, or only the one asked for. */
export async function readExpenses(
  client: Queryable,
  groupId: string,
  expenseId: string | null = null,
): Promise<Expense[]> {
  // Amounts are far below the point where a float8 stops being exact.
  const { rows } = await client.query<
    Omit<Expense, "split" | "parts"> & { splitType: Split["type"]; parts: SavedPart[] }
  >(
    `select e.id, e.description, e.amount::float8 as amount,
            to_char(e.date, 'YYYY-MM-DD') as date, e.paid_by as "paidBy",
            e.split_type as "splitType",
            json_agg(json_build_object(
              'memberId', p.member_id::text, 'amount', p.amount, 'value', p.value
            ) order by p.member_id) as parts
     from expenses e join expense_parts p on p.expense_id = e.id
     where e.group_id = $1 and ($2::bigint is null or e.id = $2)
     group by e.id order by e.date desc, e.id desc`,
    [groupId, expenseId],
  );
  return rows.map(({ splitType, parts, ...expense }) => ({
    ...expense,
    split: toSplit(splitType, parts),
    parts: parts.map(({ memberId, amount }) => ({ memberId, amount })),
  }));
}

async function readExpense(
  client: Queryable,
  groupId: string,
  expenseId: string,
): Promise<Expense> {
  const [expense] = await readExpenses(client, groupId, expenseId);
  if (!expense) throw new HttpError(404, "not_found", "Expense not found");
  return expense;
}

interface SavedPart extends ExpensePart {
  /** What was typed in for this person. Empty for an equal split. */
  value: number | null;
}

function toSplit(type: Split["type"], parts: SavedPart[]): Split {
  switch (type) {
    case "equal":
      return { type, memberIds: parts.map((p) => p.memberId) };
    case "shares":
      return { type, members: parts.map((p) => ({ memberId: p.memberId, shares: p.value! })) };
    case "exact":
      return { type, members: parts.map((p) => ({ memberId: p.memberId, amount: p.value! })) };
    case "percentage":
      return { type, members: parts.map((p) => ({ memberId: p.memberId, percentage: p.value! })) };
  }
}

/** What was typed in for each person, by member id. */
function typedValues(split: Split): Map<string, number | null> {
  switch (split.type) {
    case "equal":
      return new Map(split.memberIds.map((id) => [id, null]));
    case "shares":
      return new Map(split.members.map((m) => [m.memberId, m.shares]));
    case "exact":
      return new Map(split.members.map((m) => [m.memberId, m.amount]));
    case "percentage":
      return new Map(split.members.map((m) => [m.memberId, m.percentage]));
  }
}

async function groupSharesSplit(client: Queryable, groupId: string): Promise<Split> {
  const { rows } = await client.query<{ id: string; shares: number }>(
    "select id, shares from members where group_id = $1 and left_at is null order by id",
    [groupId],
  );
  return splitFromGroupShares(rows, rows.map((row) => row.id));
}

/**
 * Everyone in the expense must be in the group. Someone who has left can stay
 * in an expense they were already part of, but can't be put into another one.
 */
async function assertCanTakePart(
  client: Queryable,
  groupId: string,
  input: ExpenseInput,
  before?: Expense,
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    "select id from members where group_id = $1 and left_at is null",
    [groupId],
  );
  const allowed = new Set(rows.map((row) => row.id));
  if (before) {
    allowed.add(before.paidBy);
    for (const part of before.parts) allowed.add(part.memberId);
  }
  for (const id of [input.paidBy, ...typedValues(input.split).keys()]) {
    if (!allowed.has(id)) {
      throw new HttpError(400, "not_in_group", "Everyone in the expense must be in the group");
    }
  }
}

async function saveParts(
  client: PoolClient,
  groupId: string,
  expenseId: string,
  { amount, split }: ExpenseInput,
): Promise<void> {
  const parts = calculateParts(amount, split, await readMemberOrder(client, groupId));
  const values = typedValues(split);
  await client.query(
    `insert into expense_parts (expense_id, member_id, value, amount)
     select $1, * from unnest($2::bigint[], $3::bigint[], $4::bigint[])`,
    [
      expenseId,
      parts.map((p) => p.memberId),
      parts.map((p) => values.get(p.memberId)),
      parts.map((p) => p.amount),
    ],
  );
}

function calculateParts(amount: number, split: Split, memberOrder: string[]): ExpensePart[] {
  try {
    return splitExpense(amount, split, memberOrder);
  } catch (error) {
    // The request's shape is already checked, so these are what's left.
    if (error instanceof CalculationError) {
      throw new HttpError(
        400,
        "invalid_split",
        "The split must add up to the total, with each person in it only once",
      );
    }
    throw error;
  }
}

/** Someone who has left can't pay or be paid, so must not get a balance again. */
async function assertLeaversStaySettled(client: Queryable, groupId: string): Promise<void> {
  const { rows } = await client.query<{ id: string; name: string }>(
    `select id, display_name as name from members
     where group_id = $1 and left_at is not null`,
    [groupId],
  );
  if (rows.length === 0) return;
  const balances = await readBalances(client, groupId);
  for (const { id, name } of rows) {
    if (balances.find((b) => b.memberId === id)!.amount !== 0) {
      throw new HttpError(
        409,
        "member_has_left",
        `This would change what ${name} owes or is owed, but ${name} has left the group`,
      );
    }
  }
}

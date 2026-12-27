import { calculateBalances, type Balance, type Ledger } from "@tripsplit/calculations";
import type { Queryable } from "./database.js";
import { readExpenses } from "./expenses.js";

/** Everyone who is or was in the group, in its fixed order. */
export async function readMemberOrder(client: Queryable, groupId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "select id from members where group_id = $1 order by id",
    [groupId],
  );
  return rows.map((row) => row.id);
}

async function readLedger(client: Queryable, groupId: string): Promise<Ledger> {
  return {
    memberIds: await readMemberOrder(client, groupId),
    expenses: await readExpenses(client, groupId),
    // Settling up isn't built yet.
    payments: [],
  };
}

/** Includes people who have left, whose balance is always zero. */
export async function readBalances(client: Queryable, groupId: string): Promise<Balance[]> {
  return calculateBalances(await readLedger(client, groupId));
}

import type { Expense } from "./expenses.js";
import type { PoolClient } from "pg";

/** Something that happened in a group. People are stored by member id. */
export type HistoryEntry =
  | { action: "group_created"; details: { name: string } }
  | { action: "group_renamed"; details: { before: string; after: string } }
  | { action: "member_added"; details: { memberId: string; name: string } }
  | { action: "member_joined"; details: { memberId: string; name: string } }
  | { action: "member_renamed"; details: { memberId: string; before: string; after: string } }
  | { action: "member_left"; details: { memberId: string } }
  | { action: "member_removed"; details: { memberId: string } }
  | { action: "shares_changed"; details: { memberId: string; before: number; after: number } }
  | { action: "invite_link_replaced"; details: Record<string, never> }
  | { action: "expense_added"; details: { after: Expense } }
  | { action: "expense_changed"; details: { before: Expense; after: Expense } }
  | { action: "expense_deleted"; details: { before: Expense } };

/** Call in the same transaction as the change, so neither is saved alone. */
export async function recordHistory(
  client: PoolClient,
  groupId: string,
  memberId: string,
  { action, details }: HistoryEntry,
): Promise<void> {
  await client.query(
    "insert into history (group_id, member_id, action, details) values ($1, $2, $3, $4)",
    [groupId, memberId, action, details],
  );
}

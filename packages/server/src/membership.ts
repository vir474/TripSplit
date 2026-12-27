import type { PoolClient } from "pg";
import type { Queryable } from "./database.js";
import { HttpError } from "./errors.js";

/** The user's member id in the group. Not found unless they are a member. */
export async function requireMember(
  client: Queryable,
  groupId: string,
  userId: string,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "select id from members where group_id = $1 and user_id = $2",
    [groupId, userId],
  );
  if (!rows[0]) throw new HttpError(404, "not_found", "Group not found");
  return rows[0].id;
}

/**
 * Like `requireMember`, but also makes other changes to the group wait until
 * this transaction ends. Every change to a group's members or expenses needs
 * it, so that nobody can leave while an expense is being added for them.
 */
export async function lockGroup(
  client: PoolClient,
  groupId: string,
  userId: string,
): Promise<string> {
  await client.query("select from groups where id = $1 for update", [groupId]);
  return requireMember(client, groupId, userId);
}

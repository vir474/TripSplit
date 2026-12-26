import { Router } from "express";
import { z } from "zod";
import { inTransaction, type Database } from "./database.js";
import { HttpError } from "./errors.js";
import type { GoogleProfile } from "./google.js";
import { userIdOf, type Sessions } from "./sessions.js";
import { MAX_NAME_LENGTH, nameSchema } from "./validation.js";

/** Finds or creates the user. A returning user keeps the name they chose. */
export async function saveGoogleUser(db: Database, profile: GoogleProfile): Promise<string> {
  const name = (profile.name?.trim() || profile.email.split("@")[0]!)
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  const { rows } = await db.query<{ id: string }>(
    `insert into users (google_id, email, display_name) values ($1, $2, $3)
     on conflict (google_id) do update set email = excluded.email
     returning id`,
    [profile.googleId, profile.email, name],
  );
  return rows[0]!.id;
}

/**
 * Deletes the user. Their name stays in their groups, because other people's
 * balances depend on it, but is no longer linked to anyone. A group with
 * nobody left who can open it is deleted too.
 */
async function deleteAccount(db: Database, userId: string): Promise<void> {
  await inTransaction(db, async (client) => {
    // The locks keep anyone from joining these groups until this is done.
    await client.query("select from users where id = $1 for update", [userId]);
    const { rows } = await client.query<{ id: string }>(
      `select id from groups
       where id in (select group_id from members where user_id = $1)
       order by id for update`,
      [userId],
    );
    await client.query("delete from users where id = $1", [userId]);
    await client.query(
      `delete from groups g where g.id = any($1)
       and not exists (
         select from members m where m.group_id = g.id and m.user_id is not null
       )`,
      [rows.map((group) => group.id)],
    );
  });
}

export function accountRoutes(db: Database, sessions: Sessions): Router {
  const router = Router();

  router.get("/me", async (_req, res) => {
    const { rows } = await db.query(
      `select id, email, display_name as "displayName" from users where id = $1`,
      [userIdOf(res)],
    );
    // The account can be deleted on another device just after the session check.
    if (!rows[0]) throw new HttpError(401, "signed_out", "Sign in to continue");
    res.json(rows[0]);
  });

  router.patch("/me", async (req, res) => {
    const { displayName } = z.object({ displayName: nameSchema }).parse(req.body);
    const { rows } = await db.query(
      `update users set display_name = $2 where id = $1
       returning id, email, display_name as "displayName"`,
      [userIdOf(res), displayName],
    );
    if (!rows[0]) throw new HttpError(401, "signed_out", "Sign in to continue");
    res.json(rows[0]);
  });

  router.delete("/me", async (_req, res) => {
    await deleteAccount(db, userIdOf(res));
    sessions.clearCookie(res);
    res.status(204).end();
  });

  return router;
}

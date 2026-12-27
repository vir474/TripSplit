import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  inTransaction,
  isUniqueViolation,
  type Database,
  type Queryable,
} from "./database.js";
import { HttpError } from "./errors.js";
import { userIdOf } from "./sessions.js";
import { memberIdSchema, nameSchema, parseId } from "./validation.js";

export interface GroupDetails {
  id: string;
  name: string;
  currency: string;
  inviteLink: string;
  /** In the group's fixed order, which decides who gets spare cents. */
  members: { id: string; displayName: string; joined: boolean; isYou: boolean }[];
}

const currencies = new Set(Intl.supportedValuesOf("currency"));

const newGroupSchema = z.object({
  name: nameSchema,
  currency: z.string().refine((code) => currencies.has(code), {
    message: "Must be a currency code, such as USD",
  }),
});
const groupChangesSchema = z.object({ name: nameSchema });
const memberSchema = z.object({ displayName: nameSchema });
const joinSchema = z.union([
  z.strictObject({ memberId: memberIdSchema }),
  z.strictObject({ displayName: nameSchema.optional() }),
]);

export function groupRoutes(db: Database, appUrl: string): Router {
  const router = Router();

  /** The group as this user sees it. Not found unless they are a member. */
  async function readGroup(
    client: Queryable,
    groupId: string,
    userId: string,
  ): Promise<GroupDetails> {
    const group = await client.query<{ name: string; currency: string; invite_token: string }>(
      `select name, currency, invite_token from groups g where id = $1
       and exists (select from members m where m.group_id = g.id and m.user_id = $2)`,
      [groupId, userId],
    );
    if (!group.rows[0]) throw groupNotFound();
    const members = await client.query<GroupDetails["members"][number]>(
      `select id, display_name as "displayName", user_id is not null as joined,
              user_id is not distinct from $2 as "isYou"
       from members where group_id = $1 order by id`,
      [groupId, userId],
    );
    const { name, currency, invite_token } = group.rows[0];
    return {
      id: groupId,
      name,
      currency,
      inviteLink: `${appUrl}/join/${invite_token}`,
      members: members.rows,
    };
  }

  router.get("/groups", async (_req, res) => {
    const { rows } = await db.query(
      `select g.id, g.name, g.currency from groups g
       join members m on m.group_id = g.id
       where m.user_id = $1 order by g.id desc`,
      [userIdOf(res)],
    );
    res.json({ groups: rows });
  });

  router.post("/groups", async (req, res) => {
    const { name, currency } = newGroupSchema.parse(req.body);
    const userId = userIdOf(res);
    const group = await inTransaction(db, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "insert into groups (name, currency, invite_token) values ($1, $2, $3) returning id",
        [name, currency, newInviteToken()],
      );
      const groupId = rows[0]!.id;
      await addMember(client, groupId, await displayNameOf(client, userId), userId);
      return readGroup(client, groupId, userId);
    });
    res.status(201).json(group);
  });

  router.get("/groups/:groupId", async (req, res) => {
    res.json(await readGroup(db, parseId(req.params.groupId), userIdOf(res)));
  });

  router.patch("/groups/:groupId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const { name } = groupChangesSchema.parse(req.body);
    await readGroup(db, groupId, userIdOf(res));
    await db.query("update groups set name = $2 where id = $1", [groupId, name]);
    res.json(await readGroup(db, groupId, userIdOf(res)));
  });

  router.post("/groups/:groupId/members", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const { displayName } = memberSchema.parse(req.body);
    await readGroup(db, groupId, userIdOf(res));
    await addMember(db, groupId, displayName, null);
    res.status(201).json(await readGroup(db, groupId, userIdOf(res)));
  });

  /** Anyone can fix the name of someone who hasn't joined, or their own. */
  router.patch("/groups/:groupId/members/:memberId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const memberId = parseId(req.params.memberId);
    const { displayName } = memberSchema.parse(req.body);
    const userId = userIdOf(res);
    const { members } = await readGroup(db, groupId, userId);
    if (!members.some((m) => m.id === memberId)) {
      throw new HttpError(404, "not_found", "Not found");
    }
    const { rowCount } = await withNameCheck(displayName, () =>
      db.query(
        `update members set display_name = $3
         where id = $1 and group_id = $2 and (user_id is null or user_id = $4)`,
        [memberId, groupId, displayName, userId],
      ),
    );
    if (rowCount === 0) {
      throw new HttpError(403, "not_allowed", "Only they can change their name now they have joined");
    }
    res.json(await readGroup(db, groupId, userId));
  });

  /** Makes a new link, so the old one stops working. */
  router.post("/groups/:groupId/invite-link", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    await readGroup(db, groupId, userIdOf(res));
    await db.query("update groups set invite_token = $2 where id = $1", [
      groupId,
      newInviteToken(),
    ]);
    res.json(await readGroup(db, groupId, userIdOf(res)));
  });

  /** What someone with the link sees before they join. */
  router.get("/invites/:token", async (req, res) => {
    const group = await findInvite(db, req.params.token);
    const { rows } = await db.query<{ id: string; displayName: string; user_id: string | null }>(
      `select id, display_name as "displayName", user_id
       from members where group_id = $1 order by id`,
      [group.id],
    );
    res.json({
      group,
      alreadyJoined: rows.some((m) => m.user_id === userIdOf(res)),
      availableMembers: rows
        .filter((m) => m.user_id === null)
        .map(({ id, displayName }) => ({ id, displayName })),
    });
  });

  /** Takes over a name that was already added, or joins as someone new. */
  router.post("/invites/:token/join", async (req, res) => {
    const choice = joinSchema.parse(req.body);
    const userId = userIdOf(res);
    const group = await inTransaction(db, async (client) => {
      const { id: groupId } = await findInvite(client, req.params.token, "for update");
      const existing = await client.query(
        "select from members where group_id = $1 and user_id = $2",
        [groupId, userId],
      );
      if (existing.rowCount === 0) {
        if ("memberId" in choice) {
          await takeOverName(client, groupId, choice.memberId, userId);
        } else {
          const name = choice.displayName ?? (await displayNameOf(client, userId));
          await addMember(client, groupId, name, userId);
        }
      }
      return readGroup(client, groupId, userId);
    });
    res.json(group);
  });

  return router;
}

function newInviteToken(): string {
  return randomBytes(18).toString("base64url");
}

function groupNotFound(): HttpError {
  return new HttpError(404, "not_found", "Group not found");
}

async function findInvite(
  client: Queryable,
  token: string,
  lock: "for update" | "" = "",
): Promise<{ id: string; name: string; currency: string }> {
  const { rows } = await client.query(
    `select id, name, currency from groups where invite_token = $1 ${lock}`,
    [token],
  );
  if (!rows[0]) {
    throw new HttpError(404, "invite_not_found", "This invite link no longer works");
  }
  return rows[0];
}

async function displayNameOf(client: Queryable, userId: string): Promise<string> {
  const { rows } = await client.query<{ display_name: string }>(
    "select display_name from users where id = $1",
    [userId],
  );
  if (!rows[0]) throw new HttpError(401, "signed_out", "Sign in to continue");
  return rows[0].display_name;
}

async function addMember(
  client: Queryable,
  groupId: string,
  displayName: string,
  userId: string | null,
): Promise<void> {
  await withNameCheck(displayName, () =>
    client.query(
      "insert into members (group_id, display_name, user_id) values ($1, $2, $3)",
      [groupId, displayName, userId],
    ),
  );
}

async function takeOverName(
  client: Queryable,
  groupId: string,
  memberId: string,
  userId: string,
): Promise<void> {
  const { rowCount } = await client.query(
    `update members set user_id = $3
     where id = $1 and group_id = $2 and user_id is null`,
    [memberId, groupId, userId],
  );
  if (rowCount === 0) {
    throw new HttpError(409, "member_unavailable", "Someone has already joined with that name");
  }
}

async function withNameCheck<T>(displayName: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error, "members_name_in_group")) {
      throw new HttpError(409, "name_taken", `${displayName} is already in this group`);
    }
    throw error;
  }
}

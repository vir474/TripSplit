import { randomBytes } from "node:crypto";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { readBalances } from "./balances.js";
import {
  inTransaction,
  isUniqueViolation,
  type Database,
  type Queryable,
} from "./database.js";
import { HttpError } from "./errors.js";
import { recordHistory } from "./history.js";
import { lockGroup, requireMember } from "./membership.js";
import { userIdOf } from "./sessions.js";
import { memberIdSchema, nameSchema, parseId, sharesSchema } from "./validation.js";

export interface GroupDetails {
  id: string;
  name: string;
  currency: string;
  inviteLink: string;
  /** In the group's fixed order, which decides who gets spare cents. */
  members: {
    id: string;
    displayName: string;
    /** What they get in a new expense, unless it is changed there. */
    shares: number;
    joined: boolean;
    isYou: boolean;
  }[];
  /** People who left. Past expenses can still mention them. */
  formerMembers: { id: string; displayName: string }[];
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
const memberChangesSchema = z
  .strictObject({ displayName: nameSchema.optional(), shares: sharesSchema.optional() })
  .refine((changes) => Object.keys(changes).length > 0, { message: "Nothing to change" });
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
    await requireMember(client, groupId, userId);
    const group = await client.query<{ name: string; currency: string; invite_token: string }>(
      "select name, currency, invite_token from groups where id = $1",
      [groupId],
    );
    // The group can be deleted just after the membership check.
    if (!group.rows[0]) throw new HttpError(404, "not_found", "Group not found");
    const members = await client.query<GroupDetails["members"][number]>(
      `select id, display_name as "displayName", shares, user_id is not null as joined,
              user_id is not distinct from $2 as "isYou"
       from members where group_id = $1 and left_at is null order by id`,
      [groupId, userId],
    );
    const formerMembers = await client.query<GroupDetails["formerMembers"][number]>(
      `select id, display_name as "displayName"
       from members where group_id = $1 and left_at is not null order by id`,
      [groupId],
    );
    const { name, currency, invite_token } = group.rows[0];
    return {
      id: groupId,
      name,
      currency,
      inviteLink: `${appUrl}/join/${invite_token}`,
      members: members.rows,
      formerMembers: formerMembers.rows,
    };
  }

  /** Runs a change by one of the group's members, then returns the group. */
  function changeGroup(
    groupId: string,
    userId: string,
    change: (client: PoolClient, actor: string) => Promise<void>,
  ): Promise<GroupDetails> {
    return inTransaction(db, async (client) => {
      await change(client, await lockGroup(client, groupId, userId));
      return readGroup(client, groupId, userId);
    });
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
      const actor = await addMember(client, groupId, await displayNameOf(client, userId), userId);
      await recordHistory(client, groupId, actor, { action: "group_created", details: { name } });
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
    const group = await changeGroup(groupId, userIdOf(res), async (client, actor) => {
      const { rows } = await client.query<{ name: string }>(
        "select name from groups where id = $1",
        [groupId],
      );
      const before = rows[0]!.name;
      if (before === name) return;
      await client.query("update groups set name = $2 where id = $1", [groupId, name]);
      await recordHistory(client, groupId, actor, {
        action: "group_renamed",
        details: { before, after: name },
      });
    });
    res.json(group);
  });

  router.post("/groups/:groupId/members", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const { displayName } = memberSchema.parse(req.body);
    const group = await changeGroup(groupId, userIdOf(res), async (client, actor) => {
      const memberId = await addMember(client, groupId, displayName, null);
      await recordHistory(client, groupId, actor, {
        action: "member_added",
        details: { memberId, name: displayName },
      });
    });
    res.status(201).json(group);
  });

  /**
   * Anyone can change someone's shares, and fix the name of someone who hasn't
   * joined. People who have joined change their own name.
   */
  router.patch("/groups/:groupId/members/:memberId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const memberId = parseId(req.params.memberId);
    const { displayName, shares } = memberChangesSchema.parse(req.body);
    const group = await changeGroup(groupId, userIdOf(res), async (client, actor) => {
      const before = await findMember(client, groupId, memberId);
      if (displayName !== undefined && displayName !== before.name) {
        if (before.joined && memberId !== actor) {
          throw new HttpError(
            403,
            "not_allowed",
            "Only they can change their name now they have joined",
          );
        }
        await withNameCheck(displayName, () =>
          client.query("update members set display_name = $2 where id = $1", [
            memberId,
            displayName,
          ]),
        );
        await recordHistory(client, groupId, actor, {
          action: "member_renamed",
          details: { memberId, before: before.name, after: displayName },
        });
      }
      if (shares !== undefined && shares !== before.shares) {
        await client.query("update members set shares = $2 where id = $1", [memberId, shares]);
        await recordHistory(client, groupId, actor, {
          action: "shares_changed",
          details: { memberId, before: before.shares, after: shares },
        });
      }
    });
    res.json(group);
  });

  /** Leaves the group, or removes someone else from it. */
  router.delete("/groups/:groupId/members/:memberId", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const memberId = parseId(req.params.memberId);
    await inTransaction(db, async (client) => {
      const actor = await lockGroup(client, groupId, userIdOf(res));
      const { name } = await findMember(client, groupId, memberId);
      const leaving = memberId === actor;
      const balances = await readBalances(client, groupId);
      if (balances.find((b) => b.memberId === memberId)!.amount !== 0) {
        throw new HttpError(
          409,
          "not_settled",
          leaving
            ? "Settle up before you leave the group"
            : `${name} must settle up before leaving the group`,
        );
      }
      await client.query("update members set left_at = now(), user_id = null where id = $1", [
        memberId,
      ]);
      await recordHistory(client, groupId, actor, {
        action: leaving ? "member_left" : "member_removed",
        details: { memberId },
      });
      // With nobody left who can open the group, it goes too.
      await client.query(
        `delete from groups where id = $1
         and not exists (select from members where group_id = $1 and user_id is not null)`,
        [groupId],
      );
    });
    res.status(204).end();
  });

  /** Makes a new link, so the old one stops working. */
  router.post("/groups/:groupId/invite-link", async (req, res) => {
    const groupId = parseId(req.params.groupId);
    const group = await changeGroup(groupId, userIdOf(res), async (client, actor) => {
      await client.query("update groups set invite_token = $2 where id = $1", [
        groupId,
        newInviteToken(),
      ]);
      await recordHistory(client, groupId, actor, { action: "invite_link_replaced", details: {} });
    });
    res.json(group);
  });

  /** What someone with the link sees before they join. */
  router.get("/invites/:token", async (req, res) => {
    const group = await findInvite(db, req.params.token);
    const { rows } = await db.query<{ id: string; displayName: string; user_id: string | null }>(
      `select id, display_name as "displayName", user_id
       from members where group_id = $1 and left_at is null order by id`,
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
        const member =
          "memberId" in choice
            ? await takeOverName(client, groupId, choice.memberId, userId)
            : await joinAsNew(client, groupId, choice.displayName, userId);
        await recordHistory(client, groupId, member.id, {
          action: "member_joined",
          details: { memberId: member.id, name: member.name },
        });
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

/** Someone in the group now. Not found if they have left. */
async function findMember(
  client: Queryable,
  groupId: string,
  memberId: string,
): Promise<{ name: string; shares: number; joined: boolean }> {
  const { rows } = await client.query<{ name: string; shares: number; joined: boolean }>(
    `select display_name as name, shares, user_id is not null as joined
     from members where id = $1 and group_id = $2 and left_at is null`,
    [memberId, groupId],
  );
  if (!rows[0]) throw new HttpError(404, "not_found", "Not found");
  return rows[0];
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

/** Returns the new member's id. */
async function addMember(
  client: Queryable,
  groupId: string,
  displayName: string,
  userId: string | null,
): Promise<string> {
  const { rows } = await withNameCheck(displayName, () =>
    client.query<{ id: string }>(
      "insert into members (group_id, display_name, user_id) values ($1, $2, $3) returning id",
      [groupId, displayName, userId],
    ),
  );
  return rows[0]!.id;
}

async function joinAsNew(
  client: Queryable,
  groupId: string,
  displayName: string | undefined,
  userId: string,
): Promise<{ id: string; name: string }> {
  const name = displayName ?? (await displayNameOf(client, userId));
  return { id: await addMember(client, groupId, name, userId), name };
}

async function takeOverName(
  client: Queryable,
  groupId: string,
  memberId: string,
  userId: string,
): Promise<{ id: string; name: string }> {
  const { rows } = await client.query<{ id: string; name: string }>(
    `update members set user_id = $3
     where id = $1 and group_id = $2 and user_id is null and left_at is null
     returning id, display_name as name`,
    [memberId, groupId, userId],
  );
  if (!rows[0]) {
    throw new HttpError(409, "member_unavailable", "Someone has already joined with that name");
  }
  return rows[0];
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

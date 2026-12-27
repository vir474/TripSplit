import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invitePath, startTestApp, type Browser, type TestApp } from "./helpers.js";

let app: TestApp;
let asha: Browser;
let ben: Browser;
let eve: Browser;
beforeAll(async () => {
  app = await startTestApp();
  asha = await app.signIn("Asha");
  ben = await app.signIn("Ben");
  eve = await app.signIn("Eve");
});
afterAll(() => app.stop());

// A new group for each test: Asha and Ben have joined, Chloe hasn't.
let group: string;
let invite: string;
let a: string;
let b: string;
let c: string;
beforeEach(async () => {
  const created = await asha.createGroup();
  group = `/api/groups/${created.id}`;
  invite = invitePath(created);
  await ben.post(`${invite}/join`, {});
  const { body } = await asha.post(`${group}/members`, { displayName: "Chloe" });
  [a, b, c] = body.members.map((m: { id: string }) => m.id);
});

const hotel = (changes: object = {}) => ({
  description: "Hotel", amount: 1000, date: "2026-01-31", paidBy: a, ...changes,
});
const add = (changes: object = {}) => asha.post(`${group}/expenses`, hotel(changes));
const amounts = (expense: { parts: { amount: number }[] }) => expense.parts.map((p) => p.amount);
const errorOf = (r: { status: number; body: any }) => [r.status, r.body.error?.code];
const history = async () => {
  const { rows } = await app.db.query(
    "select action, member_id, details from history where group_id = $1 order by id",
    [group.split("/").pop()],
  );
  return rows;
};

describe("expenses", () => {
  it("are split by the group's shares unless told otherwise", async () => {
    await asha.patch(`${group}/members/${b}`, { shares: 2 });
    const { status, body } = await add();
    expect(status).toBe(201);
    expect(body).toEqual({
      id: expect.any(String),
      ...hotel(),
      split: {
        type: "shares",
        members: [
          { memberId: a, shares: 1 }, { memberId: b, shares: 2 }, { memberId: c, shares: 1 },
        ],
      },
      parts: [
        { memberId: a, amount: 250 }, { memberId: b, amount: 500 }, { memberId: c, amount: 250 },
      ],
    });
    expect((await ben.get(`${group}/expenses`)).body.expenses).toEqual([body]);
    expect((await ben.get(`${group}/expenses/${body.id}`)).body).toEqual(body);
  });

  it("keep their shares when the group's shares change", async () => {
    const { body } = await add();
    await asha.patch(`${group}/members/${a}`, { shares: 5 });
    expect((await asha.get(`${group}/expenses/${body.id}`)).body).toEqual(body);
  });

  it("can be split all four ways", async () => {
    const splits: [object, number[]][] = [
      [{ type: "equal", memberIds: [a, b, c] }, [334, 333, 333]],
      [{ type: "shares", members: [{ memberId: b, shares: 3 }, { memberId: c, shares: 1 }] }, [750, 250]],
      [{ type: "exact", members: [{ memberId: a, amount: 0 }, { memberId: b, amount: 1000 }] }, [0, 1000]],
      [
        { type: "percentage", members: [{ memberId: a, percentage: 3333 }, { memberId: c, percentage: 6667 }] },
        [334, 666],
      ],
    ];
    for (const [split, expected] of splits) {
      const { body } = await add({ split });
      expect(body.split).toEqual(split);
      expect(amounts(body)).toEqual(expected);
    }
  });

  it("refuse a split that doesn't add up", async () => {
    const bad = [
      { type: "exact", members: [{ memberId: a, amount: 999 }] },
      { type: "percentage", members: [{ memberId: a, percentage: 9999 }] },
      { type: "equal", memberIds: [a, a] },
    ];
    for (const split of bad) expect(errorOf(await add({ split }))).toEqual([400, "invalid_split"]);
    expect((await asha.get(`${group}/expenses`)).body.expenses).toEqual([]);
    expect((await history()).map((h) => h.action)).not.toContain("expense_added");
  });

  it("refuse details that make no sense", async () => {
    const bad = [
      { amount: 0 }, { amount: 1.5 }, { amount: "1000" }, { amount: 1e13 },
      { description: " " }, { date: "2026-02-30" }, { date: "0000-01-01" },
      { split: { type: "equal", memberIds: [] } },
      { split: { type: "shares", members: [{ memberId: a, shares: 0 }] } },
    ];
    for (const changes of bad) expect((await add(changes)).status).toBe(400);
  });

  it("refuse people from another group", async () => {
    const other = (await asha.createGroup("Other")).members[0]!.id;
    expect(errorOf(await add({ paidBy: other }))).toEqual([400, "not_in_group"]);
    const split = { type: "equal", memberIds: [a, other] };
    expect(errorOf(await add({ split }))).toEqual([400, "not_in_group"]);
  });

  it("are listed newest first", async () => {
    await add({ description: "Old", date: "2026-01-01" });
    await add({ description: "New", date: "2026-02-01" });
    await add({ description: "New too", date: "2026-02-01" });
    const { expenses } = (await asha.get(`${group}/expenses`)).body;
    expect(expenses.map((e: any) => e.description)).toEqual(["New too", "New", "Old"]);
  });

  it("can be changed and deleted by any member, and the history says who", async () => {
    const { body: before } = await add();
    const path = `${group}/expenses/${before.id}`;
    const changes = hotel({ amount: 500, paidBy: b, split: { type: "equal", memberIds: [a, c] } });
    const { body: after } = await ben.put(path, changes);
    expect(after).toMatchObject({ id: before.id, ...changes });
    expect(amounts(after)).toEqual([250, 250]);

    expect((await ben.delete(path)).status).toBe(204);
    expect((await ben.get(path)).status).toBe(404);
    expect((await ben.delete(path)).status).toBe(404);
    expect((await history()).slice(-3)).toEqual([
      { action: "expense_added", member_id: a, details: { after: before } },
      { action: "expense_changed", member_id: b, details: { before, after } },
      { action: "expense_deleted", member_id: b, details: { before: after } },
    ]);
  });

  it("are hidden from everyone outside the group", async () => {
    const { body } = await add();
    const path = `${group}/expenses/${body.id}`;
    const split = { type: "equal", memberIds: [a] };
    const responses = [
      await eve.get(`${group}/expenses`),
      await eve.post(`${group}/expenses`, hotel()),
      await eve.get(path),
      await eve.put(path, hotel({ split })),
      await eve.delete(path),
      await eve.delete(`${group}/members/${c}`),
    ];
    expect(responses.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404]);

    // Nor can one be reached through a group they are in.
    const own = await eve.createGroup();
    expect((await eve.get(`/api/groups/${own.id}/expenses/${body.id}`)).status).toBe(404);
    expect((await eve.delete(`/api/groups/${own.id}/expenses/${body.id}`)).status).toBe(404);
  });
});

describe("group shares", () => {
  it("can be changed by any member, for anyone", async () => {
    const { status, body } = await ben.patch(`${group}/members/${a}`, { shares: 3 });
    expect(status).toBe(200);
    expect(body.members[0].shares).toBe(3);
    expect((await history()).at(-1)).toEqual({
      action: "shares_changed", member_id: b, details: { memberId: a, before: 1, after: 3 },
    });
  });

  it.each([{ shares: 0 }, { shares: 1.5 }, { shares: 1001 }, {}])("refuses %j", async (body) => {
    expect((await asha.patch(`${group}/members/${a}`, body)).status).toBe(400);
  });

  it("changes nothing when only part of a change is allowed", async () => {
    const response = await asha.patch(`${group}/members/${b}`, { shares: 4, displayName: "B" });
    expect(response.status).toBe(403);
    expect((await asha.get(group)).body.members[1]).toMatchObject({ displayName: "Ben", shares: 1 });
  });
});

describe("leaving a group", () => {
  /** Ben and Asha each pay for the other, so both end at zero. */
  async function settledExpenses(): Promise<any[]> {
    const both = { type: "equal", memberIds: [a, b] };
    return [
      (await add({ split: both })).body,
      (await add({ split: both, paidBy: b })).body,
    ];
  }

  it("needs a balance of zero", async () => {
    await add();
    expect(errorOf(await ben.delete(`${group}/members/${b}`))).toEqual([409, "not_settled"]);
    expect(errorOf(await asha.delete(`${group}/members/${c}`))).toEqual([409, "not_settled"]);
    expect((await asha.get(group)).body.members).toHaveLength(3);
  });

  it("closes the group to them but keeps their past expenses", async () => {
    const [first] = await settledExpenses();
    expect((await ben.delete(`${group}/members/${b}`)).status).toBe(204);
    expect((await ben.get(group)).status).toBe(404);
    expect((await ben.get("/api/groups")).body.groups).not.toContainEqual(
      expect.objectContaining({ id: group.split("/").pop() }),
    );
    const { body } = await asha.get(group);
    expect(body.members.map((m: any) => m.id)).toEqual([a, c]);
    expect(body.formerMembers).toEqual([{ id: b, displayName: "Ben" }]);
    expect((await asha.get(`${group}/expenses/${first.id}`)).body).toEqual(first);
    expect((await history()).at(-1)).toMatchObject({ action: "member_left", member_id: b });
  });

  it("keeps them out of new expenses", async () => {
    await asha.delete(`${group}/members/${c}`);
    expect((await history()).at(-1)).toMatchObject({ action: "member_removed", member_id: a });
    expect(amounts((await add()).body)).toEqual([500, 500]);
    expect(errorOf(await add({ paidBy: c }))).toEqual([400, "not_in_group"]);
    expect((await asha.patch(`${group}/members/${c}`, { shares: 2 })).status).toBe(404);
    expect((await asha.delete(`${group}/members/${c}`)).status).toBe(404);
  });

  it("stops changes that would give them a balance again", async () => {
    const [first] = await settledExpenses();
    await ben.delete(`${group}/members/${b}`);
    const path = `${group}/expenses/${first.id}`;
    const { id: _id, parts: _parts, ...same } = first;

    expect(errorOf(await asha.delete(path))).toEqual([409, "member_has_left"]);
    expect(errorOf(await asha.put(path, { ...same, amount: 2000 }))).toEqual([409, "member_has_left"]);
    expect((await asha.get(path)).body).toEqual(first);
    expect((await asha.put(path, { ...same, description: "Hostel" })).status).toBe(200);
  });

  it("frees the name, and lets them join again as someone new", async () => {
    await ben.delete(`${group}/members/${b}`);
    expect((await asha.get(invite)).body.availableMembers).toEqual([{ id: c, displayName: "Chloe" }]);
    expect((await ben.post(`${invite}/join`, { memberId: b })).status).toBe(409);
    const { status, body } = await ben.post(`${invite}/join`, {});
    expect(status).toBe(200);
    expect(body.members.map((m: any) => m.displayName)).toEqual(["Asha", "Chloe", "Ben"]);
    expect(body.members[2].id).not.toBe(b);
  });

  it("deletes the group once nobody can open it", async () => {
    await settledExpenses();
    await ben.delete(`${group}/members/${b}`);
    expect((await asha.delete(`${group}/members/${a}`)).status).toBe(204);
    for (const table of ["groups", "members", "expenses", "history"]) {
      const column = table === "groups" ? "id" : "group_id";
      const { rowCount } = await app.db.query(`select from ${table} where ${column} = $1`, [
        group.split("/").pop(),
      ]);
      expect([table, rowCount]).toEqual([table, 0]);
    }
  });

  it("can't happen while an expense is being added for them", async () => {
    for (let i = 0; i < 5; i++) {
      const { body } = await asha.post(`${group}/members`, { displayName: `Guest ${i}` });
      const guest = body.members.at(-1).id;
      const split = { type: "equal", memberIds: [guest] };
      const [added, removed] = await Promise.all([
        add({ split }), asha.delete(`${group}/members/${guest}`),
      ]);
      expect([[201, 409], [400, 204]]).toContainEqual([added.status, removed.status]);
    }
  });
});

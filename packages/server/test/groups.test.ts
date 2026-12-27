import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invitePath, startTestApp, type Browser, type TestApp } from "./helpers.js";

let app: TestApp;
let asha: Browser;
let ben: Browser;
beforeAll(async () => {
  app = await startTestApp();
  asha = await app.signIn("Asha");
  ben = await app.signIn("Ben");
});
afterAll(() => app.stop());

const names = (group: { members: { displayName: string }[] }) =>
  group.members.map((m) => m.displayName);

describe("groups", () => {
  it("starts with the person who made it", async () => {
    const response = await asha.post("/api/groups", { name: " Goa trip ", currency: "INR" });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      id: expect.any(String),
      name: "Goa trip",
      currency: "INR",
      inviteLink: expect.stringMatching(new RegExp(`^${app.appUrl}/join/[\\w-]{24}$`)),
      members: [
        { id: expect.any(String), displayName: "Asha", shares: 1, joined: true, isYou: true },
      ],
      formerMembers: [],
    });
    const { groups } = (await asha.get("/api/groups")).body;
    expect(groups[0]).toEqual({ id: response.body.id, name: "Goa trip", currency: "INR" });
  });

  it.each([
    { name: "", currency: "INR" },
    { name: "Goa", currency: "rupees" },
    { name: "x".repeat(51), currency: "INR" },
    { currency: "INR" },
    undefined,
  ])("refuses %j", async (body) => {
    expect((await asha.post("/api/groups", body)).status).toBe(400);
  });

  it("adds people by name, in a fixed order", async () => {
    const { id, members } = await asha.createGroup();
    await asha.post(`/api/groups/${id}/members`, { displayName: "Chloe" });
    await asha.post(`/api/groups/${id}/members`, { displayName: "Ben" });
    const renamed = await asha.patch(`/api/groups/${id}/members/${members[0]!.id}`, {
      displayName: "Asha P",
    });
    expect(names(renamed.body)).toEqual(["Asha P", "Chloe", "Ben"]);
  });

  it("refuses the same name twice, ignoring capitals", async () => {
    const { id } = await asha.createGroup();
    const response = await asha.post(`/api/groups/${id}/members`, { displayName: "ASHA" });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("name_taken");
  });

  it("can be renamed", async () => {
    const { id } = await asha.createGroup();
    expect((await asha.patch(`/api/groups/${id}`, { name: "Kerala" })).body.name).toBe("Kerala");
  });

  it("hides everything from people who aren't in it", async () => {
    const { id, members } = await asha.createGroup();
    const responses = await Promise.all([
      ben.get(`/api/groups/${id}`),
      ben.patch(`/api/groups/${id}`, { name: "Mine" }),
      ben.post(`/api/groups/${id}/members`, { displayName: "Eve" }),
      ben.patch(`/api/groups/${id}/members/${members[0]!.id}`, { displayName: "Eve" }),
      ben.post(`/api/groups/${id}/invite-link`),
      ben.get("/api/groups/not-a-number"),
    ]);
    expect(responses.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect((await ben.get("/api/groups")).body.groups).toEqual([]);
    const after = (await asha.get(`/api/groups/${id}`)).body;
    expect([after.name, names(after)]).toEqual(["Goa trip", ["Asha"]]);
  });

  it("can't rename a member through a different group", async () => {
    const other = await ben.createGroup("Ben's group");
    const mine = await asha.createGroup();
    const response = await asha.patch(
      `/api/groups/${mine.id}/members/${other.members[0]!.id}`,
      { displayName: "Eve" },
    );
    expect(response.status).toBe(404);
  });
});

describe("invite links", () => {
  it("lets someone take over the name already added for them", async () => {
    const { id } = await asha.createGroup();
    const group = (await asha.post(`/api/groups/${id}/members`, { displayName: "Benjamin" })).body;
    const benjamin = group.members[1];

    expect((await ben.get(invitePath(group))).body).toEqual({
      group: { id, name: "Goa trip", currency: "INR" },
      alreadyJoined: false,
      availableMembers: [{ id: benjamin.id, displayName: "Benjamin" }],
    });

    const joined = await ben.post(`${invitePath(group)}/join`, { memberId: benjamin.id });
    expect(joined.status).toBe(200);
    expect(joined.body.members).toEqual([
      { id: group.members[0].id, displayName: "Asha", shares: 1, joined: true, isYou: false },
      { id: benjamin.id, displayName: "Benjamin", shares: 1, joined: true, isYou: true },
    ]);
    expect((await ben.get(invitePath(group))).body).toMatchObject({
      alreadyJoined: true, availableMembers: [],
    });

    const rename = `/api/groups/${id}/members/${benjamin.id}`;
    expect((await asha.patch(rename, { displayName: "B" })).status).toBe(403);
    expect((await ben.patch(rename, { displayName: "B" })).status).toBe(200);
  });

  it("lets someone join as a new person", async () => {
    const group = await asha.createGroup();
    const joined = await ben.post(`${invitePath(group)}/join`, {});
    expect(names(joined.body)).toEqual(["Asha", "Ben"]);
  });

  it("asks for another name when theirs is taken", async () => {
    const group = await asha.createGroup();
    await asha.post(`/api/groups/${group.id}/members`, { displayName: "Ben" });
    const taken = await ben.post(`${invitePath(group)}/join`, {});
    expect([taken.status, taken.body.error.code]).toEqual([409, "name_taken"]);
    const joined = await ben.post(`${invitePath(group)}/join`, { displayName: "Ben S" });
    expect(names(joined.body)).toEqual(["Asha", "Ben", "Ben S"]);
  });

  it("changes nothing when someone joins twice", async () => {
    const group = await asha.createGroup();
    await asha.post(`/api/groups/${group.id}/members`, { displayName: "Chloe" });
    const joins = await Promise.all([1, 2, 3].map(() => ben.post(`${invitePath(group)}/join`, {})));
    expect(joins.map((j) => j.status)).toEqual([200, 200, 200]);
    expect(names((await asha.get(`/api/groups/${group.id}`)).body)).toEqual([
      "Asha", "Chloe", "Ben",
    ]);
  });

  it("gives a name to only one of two people who pick it at once", async () => {
    const chloe = await app.signIn("Chloe");
    const { id } = await asha.createGroup();
    const group = (await asha.post(`/api/groups/${id}/members`, { displayName: "Sam" })).body;
    const joins = await Promise.all(
      [ben, chloe].map((b) => b.post(`${invitePath(group)}/join`, { memberId: group.members[1].id })),
    );
    expect(joins.map((j) => j.status).sort()).toEqual([200, 409]);
  });

  it("can't take over a name in a different group", async () => {
    const other = await asha.createGroup("Other");
    const { body } = await asha.post(`/api/groups/${other.id}/members`, { displayName: "Sam" });
    const group = await asha.createGroup();
    const response = await ben.post(`${invitePath(group)}/join`, { memberId: body.members[1].id });
    expect(response.status).toBe(409);
  });

  it("stops working once it is replaced", async () => {
    const old = await asha.createGroup();
    const { body: group } = await asha.post(`/api/groups/${old.id}/invite-link`);
    expect((await ben.get(invitePath(old))).status).toBe(404);
    expect((await ben.post(`${invitePath(old)}/join`, {})).status).toBe(404);
    expect((await ben.post(`${invitePath(group)}/join`, {})).status).toBe(200);
  });
});

describe("deleting an account", () => {
  it("keeps the name in shared groups and deletes groups nobody can open", async () => {
    const dev = await app.signIn("Dev");
    const alone = await dev.createGroup("Just Dev");
    const shared = await asha.createGroup();
    await dev.post(`${invitePath(shared)}/join`, {});

    expect((await dev.request("DELETE", "/api/me")).status).toBe(204);
    expect((await dev.get("/api/me")).status).toBe(401);
    expect((await asha.get(`/api/groups/${shared.id}`)).body.members[1]).toMatchObject({
      displayName: "Dev", joined: false,
    });
    const left = await app.db.query("select from groups where id = $1", [alone.id]);
    expect(left.rowCount).toBe(0);

    const devAgain = await app.signIn("Dev");
    expect((await devAgain.get("/api/groups")).body.groups).toEqual([]);
  });
});

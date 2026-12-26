import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "../src/database.js";
import { startTestApp, type TestApp } from "./helpers.js";

let app: TestApp;
beforeAll(async () => {
  app = await startTestApp();
});
afterAll(() => app.stop());
afterEach(() => {
  app.google.fault = undefined;
  vi.restoreAllMocks();
});

describe("signing in with Google", () => {
  it("creates an account with the name from Google", async () => {
    const asha = await app.signIn("Asha");
    expect((await asha.get("/api/me")).body).toEqual({
      id: expect.any(String), email: "asha@example.com", displayName: "Asha",
    });
  });

  it("finds the same account on another device, even if the email changed", async () => {
    const phone = await app.signIn("Ben");
    await phone.patch("/api/me", { displayName: "Benny" });
    const { id } = (await phone.get("/api/me")).body;

    app.google.account = { sub: "google-ben", email: "new@example.com", name: "Ben" };
    const laptop = app.browser();
    await laptop.signIn();
    expect((await laptop.get("/api/me")).body).toEqual({
      id, email: "new@example.com", displayName: "Benny",
    });
  });

  it("uses the email address when Google gives no name", async () => {
    app.google.account = { sub: "google-noname", email: "sam@example.com" };
    const sam = app.browser();
    await sam.signIn();
    expect((await sam.get("/api/me")).body.displayName).toBe("sam");
  });

  it("returns to the page the person came from", async () => {
    expect(await app.browser().signIn("/join/abc?x=1")).toBe(`${app.appUrl}/join/abc?x=1`);
  });

  it.each(["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"])(
    "never sends the person to another website: %s",
    async (returnTo) => {
      expect(await app.browser().signIn(returnTo)).toBe(`${app.appUrl}/`);
    },
  );

  it("handles someone cancelling on Google's page", async () => {
    app.google.fault = "cancel";
    const browser = app.browser();
    expect(await browser.signIn()).toBe(`${app.appUrl}/?signInError=cancelled`);
    expect((await browser.get("/api/me")).status).toBe(401);
  });

  it.each(["wrong key", "wrong nonce"] as const)("refuses an answer with the %s", async (fault) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app.google.fault = fault;
    const browser = app.browser();
    expect(await browser.signIn()).toBe(`${app.appUrl}/?signInError=failed`);
    expect((await browser.get("/api/me")).status).toBe(401);
  });

  it("refuses a sign-in that was started in another browser", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const callback = await app.browser().goToGoogle();

    const neverStarted = await app.browser().get(callback);
    expect(neverStarted.headers.get("Location")).toBe(`${app.appUrl}/?signInError=expired`);

    const victim = app.browser();
    await victim.goToGoogle();
    const mixedUp = await victim.get(callback);
    expect(mixedUp.headers.get("Location")).toBe(`${app.appUrl}/?signInError=failed`);
    expect((await victim.get("/api/me")).status).toBe(401);
  });
});

describe("sessions", () => {
  it("needs one for every API address", async () => {
    const response = await app.browser().get("/api/groups");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("signed_out");
  });

  it("ends on the server when the person signs out", async () => {
    const asha = await app.signIn("Asha");
    const copied = app.browser();
    copied.cookies.set("session", asha.cookies.get("session")!);
    expect((await copied.get("/api/me")).status).toBe(200);

    expect((await asha.post("/auth/sign-out")).status).toBe(204);
    expect(asha.cookies.has("session")).toBe(false);
    expect((await copied.get("/api/me")).status).toBe(401);
  });

  it("expires", async () => {
    const dev = await app.signIn("Dev");
    const { id } = (await dev.get("/api/me")).body;
    await app.db.query("update sessions set expires_at = now() where user_id = $1", [id]);
    expect((await dev.get("/api/me")).status).toBe(401);
  });

  it("refuses changes sent from another website", async () => {
    const asha = await app.signIn("Asha");
    const change = { displayName: "Hacked" };
    const evil = await asha.request("PATCH", "/api/me", change, { Origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const own = await asha.request("PATCH", "/api/me", { displayName: "Asha" }, { Origin: app.appUrl });
    expect(own.status).toBe(200);
  });
});

it("can run the migrations again without changing anything", async () => {
  await migrate(app.db);
  await Promise.all([migrate(app.db), migrate(app.db)]);
});

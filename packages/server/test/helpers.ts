import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { createApp } from "../src/app.js";
import { connect, migrate } from "../src/database.js";
import type { GroupDetails } from "../src/groups.js";
import { startFakeGoogle } from "./fake-google.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://tripsplit:tripsplit@localhost:5432/tripsplit";

/** Runs the whole server on a new, empty database, deleted by `stop`. */
export async function startTestApp() {
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  const databaseName = `tripsplit_test_${crypto.randomUUID().replaceAll("-", "")}`;
  await admin.query(`create database ${databaseName}`);
  const databaseUrl = new URL(TEST_DATABASE_URL);
  databaseUrl.pathname = databaseName;
  const db = connect(databaseUrl.href);
  await migrate(db);

  const google = await startFakeGoogle("test-client");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const appUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on(
    "request",
    createApp({
      db,
      appUrl,
      google: { issuer: google.issuer, clientId: "test-client", clientSecret: "test-secret" },
    }),
  );

  return {
    db,
    google,
    appUrl,
    browser: () => new Browser(appUrl),

    /** A new browser, signed in as this person. */
    async signIn(name: string): Promise<Browser> {
      const id = name.toLowerCase();
      google.account = { sub: `google-${id}`, email: `${id}@example.com`, name };
      const browser = new Browser(appUrl);
      await browser.signIn();
      return browser;
    },

    async stop() {
      server.closeAllConnections();
      server.close();
      google.close();
      await db.end();
      await admin.query(`drop database ${databaseName}`);
      await admin.end();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof startTestApp>>;

/** Sends requests and keeps cookies, as a browser would. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(private readonly appUrl: string) {}

  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any; headers: Headers }> {
    const response = await fetch(new URL(path, this.appUrl), {
      method,
      redirect: "manual",
      headers: {
        Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) this.cookies.set(name!, value);
      else this.cookies.delete(name!);
    }
    const text = await response.text();
    const isJson = response.headers.get("Content-Type")?.includes("json");
    return {
      status: response.status,
      body: isJson ? JSON.parse(text) : text,
      headers: response.headers,
    };
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body?: unknown) => this.request("POST", path, body);
  put = (path: string, body: unknown) => this.request("PUT", path, body);
  delete = (path: string) => this.request("DELETE", path);
  patch = (path: string, body: unknown) => this.request("PATCH", path, body);

  /** Goes to Google and returns the address Google sends the browser back to. */
  async goToGoogle(returnTo?: string): Promise<string> {
    const query = returnTo === undefined ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
    const start = await this.get(`/auth/google${query}`);
    const google = await fetch(start.headers.get("Location")!, { redirect: "manual" });
    return google.headers.get("Location")!;
  }

  /** Signs in and returns the address the person ends up at. */
  async signIn(returnTo?: string): Promise<string> {
    const callback = await this.goToGoogle(returnTo);
    return (await this.get(callback)).headers.get("Location")!;
  }

  async createGroup(name = "Goa trip"): Promise<GroupDetails> {
    return (await this.post("/api/groups", { name, currency: "INR" })).body;
  }
}

/** The part of the API that belongs to a group's invite link. */
export function invitePath(group: GroupDetails): string {
  return `/api/invites/${group.inviteLink.split("/").pop()}`;
}

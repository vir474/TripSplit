import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions, Request, RequestHandler, Response } from "express";
import { parseCookie } from "cookie";
import type { Database } from "./database.js";
import { HttpError } from "./errors.js";

const COOKIE = "session";
const LIFETIME_DAYS = 30;

export class Sessions {
  private readonly cookieOptions: CookieOptions;

  constructor(
    private readonly db: Database,
    appUrl: string,
  ) {
    this.cookieOptions = {
      httpOnly: true,
      sameSite: "lax",
      secure: appUrl.startsWith("https:"),
      path: "/",
    };
  }

  /** Signs the browser in, replacing any session it already had. */
  async start(req: Request, res: Response, userId: string): Promise<void> {
    const token = randomBytes(32).toString("base64url");
    await this.db.query(
      "delete from sessions where expires_at < now() or token_hash = $1",
      [currentTokenHash(req)],
    );
    await this.db.query(
      `insert into sessions (token_hash, user_id, expires_at)
       values ($1, $2, now() + make_interval(days => $3))`,
      [hash(token), userId, LIFETIME_DAYS],
    );
    res.cookie(COOKIE, token, {
      ...this.cookieOptions,
      maxAge: LIFETIME_DAYS * 24 * 60 * 60 * 1000,
    });
  }

  async end(req: Request, res: Response): Promise<void> {
    await this.db.query("delete from sessions where token_hash = $1", [
      currentTokenHash(req),
    ]);
    this.clearCookie(res);
  }

  clearCookie(res: Response): void {
    res.clearCookie(COOKIE, this.cookieOptions);
  }

  /** Lets only signed-in people through. Read who it is with `userIdOf`. */
  readonly requireUser: RequestHandler = async (req, res, next) => {
    const { rows } = await this.db.query<{ user_id: string }>(
      "select user_id from sessions where token_hash = $1 and expires_at > now()",
      [currentTokenHash(req)],
    );
    if (!rows[0]) throw new HttpError(401, "signed_out", "Sign in to continue");
    res.locals["userId"] = rows[0].user_id;
    next();
  };
}

export function userIdOf(res: Response): string {
  return res.locals["userId"] as string;
}

function currentTokenHash(req: Request): Buffer | null {
  const token = parseCookie(req.headers.cookie ?? "")[COOKIE];
  return token ? hash(token) : null;
}

function hash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

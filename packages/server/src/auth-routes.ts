import { parseCookie } from "cookie";
import { Router, type CookieOptions, type Request } from "express";
import * as oidc from "openid-client";
import { z } from "zod";
import { saveGoogleUser } from "./accounts.js";
import type { Database } from "./database.js";
import type { GoogleSignIn } from "./google.js";
import type { Sessions } from "./sessions.js";

export const CALLBACK_PATH = "/auth/google/callback";

const PENDING_COOKIE = "pending_sign_in";
const pendingSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  returnTo: z.string(),
});

export function authRoutes(
  db: Database,
  sessions: Sessions,
  google: GoogleSignIn,
  appUrl: string,
): Router {
  const router = Router();
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl.startsWith("https:"),
    path: "/auth/google",
  };

  /** `returnTo` is the page to open afterwards, such as an invite link's path. */
  router.get("/auth/google", async (req, res) => {
    const { url, pending } = await google.begin();
    const returnTo = pathInApp(req.query["returnTo"], appUrl);
    res.cookie(PENDING_COOKIE, JSON.stringify({ ...pending, returnTo }), {
      ...cookieOptions,
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(url.href);
  });

  router.get(CALLBACK_PATH, async (req, res) => {
    const pending = readPending(req);
    res.clearCookie(PENDING_COOKIE, cookieOptions);
    if (!pending) {
      res.redirect(`${appUrl}/?signInError=expired`);
      return;
    }

    let profile;
    try {
      profile = await google.finish(new URL(req.originalUrl, appUrl), pending);
    } catch (error) {
      const cancelled =
        error instanceof oidc.AuthorizationResponseError && error.error === "access_denied";
      if (!cancelled) console.error("Google sign-in failed", error);
      res.redirect(`${appUrl}/?signInError=${cancelled ? "cancelled" : "failed"}`);
      return;
    }

    await sessions.start(req, res, await saveGoogleUser(db, profile));
    res.redirect(appUrl + pathInApp(pending.returnTo, appUrl));
  });

  router.post("/auth/sign-out", async (req, res) => {
    await sessions.end(req, res);
    res.status(204).end();
  });

  return router;
}

function readPending(req: Request): z.infer<typeof pendingSchema> | undefined {
  try {
    const cookie = parseCookie(req.headers.cookie ?? "")[PENDING_COOKIE];
    return pendingSchema.parse(JSON.parse(cookie ?? ""));
  } catch {
    return undefined;
  }
}

/** Keeps a link from using sign-in to send someone to another website. */
function pathInApp(value: unknown, appUrl: string): string {
  if (typeof value !== "string" || !URL.canParse(value, appUrl)) return "/";
  const url = new URL(value, appUrl);
  return url.origin === appUrl ? url.pathname + url.search + url.hash : "/";
}

import express, { type Express, type RequestHandler } from "express";
import { accountRoutes } from "./accounts.js";
import { authRoutes, CALLBACK_PATH } from "./auth-routes.js";
import type { GoogleConfig } from "./config.js";
import type { Database } from "./database.js";
import { handleErrors, HttpError } from "./errors.js";
import { expenseRoutes } from "./expenses.js";
import { GoogleSignIn } from "./google.js";
import { groupRoutes } from "./groups.js";
import { Sessions } from "./sessions.js";

export function createApp(options: {
  db: Database;
  appUrl: string;
  google: GoogleConfig;
}): Express {
  const { db, appUrl } = options;
  const sessions = new Sessions(db, appUrl);
  const google = new GoogleSignIn(options.google, appUrl + CALLBACK_PATH);

  const app = express();
  app.disable("x-powered-by");
  app.use(refuseOtherSites(appUrl));
  app.use(authRoutes(db, sessions, google, appUrl));

  // Personal data, so browsers must not keep copies.
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api", sessions.requireUser, express.json());
  app.use("/api", accountRoutes(db, sessions), groupRoutes(db, appUrl), expenseRoutes(db));

  app.use(() => {
    throw new HttpError(404, "not_found", "Not found");
  });
  app.use(handleErrors);
  return app;
}

/** Stops another website making changes through a signed-in person's browser. */
function refuseOtherSites(appUrl: string): RequestHandler {
  return (req, _res, next) => {
    const { origin } = req.headers;
    const onlyReads = req.method === "GET" || req.method === "HEAD";
    if (!onlyReads && origin !== undefined && origin !== appUrl) {
      throw new HttpError(403, "wrong_origin", "This request came from another website");
    }
    next();
  };
}

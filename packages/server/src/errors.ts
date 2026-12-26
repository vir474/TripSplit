import type { ErrorRequestHandler } from "express";
import { z } from "zod";

/** An error whose message is safe and useful to show to the user. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    /** A fixed name for the web app to check, such as "name_taken". */
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// Express recognises an error handler by its four parameters.
export const handleErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const known = toHttpError(error);
  if (!known) console.error(error);
  const { status, code, message } =
    known ?? new HttpError(500, "server_error", "Something went wrong");
  res.status(status).json({ error: { code, message } });
};

function toHttpError(error: unknown): HttpError | undefined {
  if (error instanceof HttpError) return error;
  if (error instanceof z.ZodError) {
    return new HttpError(400, "invalid_request", z.prettifyError(error));
  }
  // Express's own errors, such as a body that isn't valid JSON.
  if (error instanceof Error && "status" in error) {
    const { status } = error;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return new HttpError(status, "invalid_request", error.message);
    }
  }
  return undefined;
}

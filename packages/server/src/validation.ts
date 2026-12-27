import { z } from "zod";
import { HttpError } from "./errors.js";

export const MAX_NAME_LENGTH = 50;

export const nameSchema = z.string().trim().min(1).max(MAX_NAME_LENGTH);

const idSchema = z.string().regex(/^\d{1,18}$/);

/** An id from the address. One that can't exist is simply not found. */
export function parseId(value: unknown): string {
  const id = idSchema.safeParse(value);
  if (!id.success) throw new HttpError(404, "not_found", "Not found");
  return id.data;
}

export const memberIdSchema = idSchema;

export const sharesSchema = z.int().min(1).max(1000);

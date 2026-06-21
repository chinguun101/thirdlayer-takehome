import type { Context } from "hono";
import { ZodError } from "zod";
import { QueryError } from "../query/index.js";

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Map a thrown error to a JSON HTTP response. Shared by the data API and the admin API. */
export function mapError(c: Context, err: unknown): Response {
  if (err instanceof QueryError) return c.json({ error: err.message }, 400);
  if (err instanceof ZodError) return c.json({ error: "validation failed", details: err.issues }, 400);
  if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
  if (err instanceof ConflictError) return c.json({ error: err.message }, 409);
  console.error("[api] unhandled error:", err);
  return c.json({ error: "internal error" }, 500);
}

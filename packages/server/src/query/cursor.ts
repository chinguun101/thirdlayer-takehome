import { Buffer } from "node:buffer";
import { QueryError } from "./filter.js";

/** Opaque keyset cursor: the sort-key tuple (+ pk) of the last row of the previous page. */
export function encodeCursor(values: unknown[]): string {
  return Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): unknown[] {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(decoded)) throw new Error("not an array");
    return decoded;
  } catch {
    throw new QueryError("invalid start_cursor");
  }
}

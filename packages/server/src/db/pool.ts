import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { databaseUrl } from "./config.js";

export type { Pool, PoolClient };

let pool: Pool | undefined;

/** The process-wide connection pool (lazily created from DATABASE_URL). */
export function getPool(): Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: databaseUrl(), max: 10 });
  }
  return pool;
}

/** Close the shared pool. For graceful shutdown and test teardown. */
export async function closePool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

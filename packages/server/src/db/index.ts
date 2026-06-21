import type { PoolClient } from "pg";
import { getPool } from "./pool.js";

export { getPool, closePool } from "./pool.js";
export type { Pool, PoolClient } from "./pool.js";

export type IsolationLevel = "read committed" | "repeatable read" | "serializable";

function isolationSql(level: IsolationLevel): string {
  switch (level) {
    case "read committed":
      return "ISOLATION LEVEL READ COMMITTED";
    case "repeatable read":
      return "ISOLATION LEVEL REPEATABLE READ";
    case "serializable":
      return "ISOLATION LEVEL SERIALIZABLE";
  }
}

export interface TxOptions {
  /** Snapshot isolation for multi-row reads; defaults to Postgres' READ COMMITTED. */
  isolation?: IsolationLevel;
  readOnly?: boolean;
}

/** Run `fn` inside a transaction. Commits on success, rolls back on any throw. */
export async function withTransaction<T>(
  fn: (tx: PoolClient) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const modes: string[] = [];
    if (opts.isolation) modes.push(isolationSql(opts.isolation));
    if (opts.readOnly) modes.push("READ ONLY");
    if (modes.length) await client.query(`SET TRANSACTION ${modes.join(", ")}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Non-superuser role the data API runs as so RLS actually enforces (see migration 0002). */
const DATA_API_ROLE = "thirdlayer_app";

/**
 * Run `fn` in a transaction scoped to `tenantId` — the data-API path. Sets the
 * transaction-local `app.tenant_id` GUC and drops to the RLS-subject `thirdlayer_app`
 * role so Row-Level Security genuinely enforces tenant isolation (superusers/owners
 * bypass RLS otherwise). The repository layer still filters `tenant_id` explicitly in
 * every statement — RLS is the backstop, not the only guard (Rationale C1).
 *
 * Trusted control-plane code (deploy, scheduler, sync apply) uses `withTransaction`
 * instead: it legitimately operates across tenants and relies on explicit predicates.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: PoolClient) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  return withTransaction(async (tx) => {
    // set_config(name, value, is_local=true) is the parameterized equivalent of
    // `SET LOCAL app.tenant_id = ...` — no string interpolation of the tenant id.
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    // Role name is a fixed constant (never user input), so inlining is injection-safe.
    await tx.query(`SET LOCAL ROLE ${DATA_API_ROLE}`);
    return fn(tx);
  }, opts);
}

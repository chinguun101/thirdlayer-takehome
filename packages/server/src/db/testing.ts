import { randomUUID } from "node:crypto";
import process from "node:process";
import pg from "pg";
import { databaseUrl, loadEnv } from "./config.js";
import { migrate } from "./migrate.js";
import { getPool } from "./pool.js";
import { withTransaction } from "./index.js";

const TEST_DB_SUFFIX = "_test";
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function deriveTestUrls(base: string): { testUrl: string; dbName: string; adminUrl: string } {
  const u = new URL(base);
  const baseName = u.pathname.replace(/^\//, "") || "thirdlayer";
  const dbName = baseName.endsWith(TEST_DB_SUFFIX) ? baseName : baseName + TEST_DB_SUFFIX;
  u.pathname = `/${dbName}`;
  const admin = new URL(base);
  admin.pathname = "/postgres"; // maintenance DB for CREATE DATABASE
  return { testUrl: u.href, dbName, adminUrl: admin.href };
}

let ready: Promise<void> | undefined;

/**
 * Idempotently create + migrate a dedicated `*_test` database and point this process
 * at it (subsequent `getPool()` calls use it). Safe to call from many test files; the
 * work runs once per worker.
 */
export function ensureTestDatabaseReady(): Promise<void> {
  ready ??= (async () => {
    loadEnv();
    const base = process.env.DATABASE_URL ?? databaseUrl();
    const { testUrl, dbName, adminUrl } = deriveTestUrls(base);
    if (!SAFE_IDENT.test(dbName)) throw new Error(`Unsafe test database name: ${dbName}`);

    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
    } finally {
      await admin.end();
    }

    process.env.DATABASE_URL = testUrl; // getPool() reads this lazily
    await migrate();
  })();
  return ready;
}

/** A fresh random tenant id — the cheapest per-test isolation in a shared row store. */
export const freshTenant = (): string => randomUUID();

/** Truncate every data/metadata table. Used by tests that need a clean slate. */
export async function truncateAll(): Promise<void> {
  await getPool().query(
    "TRUNCATE rows, idempotency_keys, sync_runs, sync_state, syncs, table_definitions RESTART IDENTITY CASCADE",
  );
}

/** Seed a minimal table_definition (control-plane insert) and return its id. */
export async function seedTableDef(tenantId: string, name = "issues"): Promise<string> {
  const id = randomUUID();
  await withTransaction((tx) =>
    tx.query(
      `INSERT INTO table_definitions (id, tenant_id, name, primary_key, schema, version)
       VALUES ($1, $2, $3, 'id', '{}'::jsonb, 1)`,
      [id, tenantId, name],
    ),
  );
  return id;
}

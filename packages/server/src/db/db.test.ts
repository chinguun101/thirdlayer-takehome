import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool, getPool, withTenant, withTransaction } from "./index.js";
import { ensureTestDatabaseReady, freshTenant } from "./testing.js";

/** Create a table_definition via the control-plane path (superuser, cross-tenant). */
async function createTableDef(tenantId: string, name = "issues"): Promise<string> {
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

describe("db layer", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("connects (SELECT 1)", async () => {
    const r = await getPool().query<{ one: number }>("SELECT 1 AS one");
    expect(r.rows[0]?.one).toBe(1);
  });

  it("applied the baseline migrations (core tables exist)", async () => {
    const expected = [
      "idempotency_keys",
      "rows",
      "sync_runs",
      "sync_state",
      "syncs",
      "table_definitions",
    ];
    const r = await getPool().query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [expected],
    );
    expect(r.rows.map((x) => x.table_name).sort()).toEqual(expected);
  });

  it("inserts and reads a row under tenant scope (data-API path)", async () => {
    const tenant = freshTenant();
    const tableId = await createTableDef(tenant);
    await withTenant(tenant, async (tx) => {
      await tx.query(
        `INSERT INTO rows (tenant_id, table_id, pk, data, schema_ver)
         VALUES ($1, $2, 'ISSUE-1', '{"title":"hi"}'::jsonb, 1)`,
        [tenant, tableId],
      );
      const got = await tx.query<{ data: { title: string } }>(
        `SELECT data FROM rows WHERE tenant_id = $1 AND table_id = $2`,
        [tenant, tableId],
      );
      expect(got.rowCount).toBe(1);
      expect(got.rows[0]?.data.title).toBe("hi");
    });
  });

  it("RLS hides another tenant's rows even with no explicit predicate", async () => {
    const tenantA = freshTenant();
    const tableId = await createTableDef(tenantA);
    await withTenant(tenantA, (tx) =>
      tx.query(
        `INSERT INTO rows (tenant_id, table_id, pk, data, schema_ver)
         VALUES ($1, $2, 'A-1', '{}'::jsonb, 1)`,
        [tenantA, tableId],
      ),
    );

    const tenantB = freshTenant();
    await withTenant(tenantB, async (tx) => {
      const all = await tx.query(`SELECT pk FROM rows`); // deliberately unscoped
      expect(all.rowCount).toBe(0);
    });
  });

  it("RLS WITH CHECK rejects writing a row tagged for another tenant", async () => {
    const tenantA = freshTenant();
    const tenantB = freshTenant();
    const tableId = await createTableDef(tenantA);
    await expect(
      withTenant(tenantB, (tx) =>
        tx.query(
          `INSERT INTO rows (tenant_id, table_id, pk, data, schema_ver)
           VALUES ($1, $2, 'X', '{}'::jsonb, 1)`,
          [tenantA, tableId], // tenant_id = A while the session is scoped to B
        ),
      ),
    ).rejects.toThrow();
  });
});

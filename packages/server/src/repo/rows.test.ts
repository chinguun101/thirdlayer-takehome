import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool, withTenant, withTransaction } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant, seedTableDef } from "../db/testing.js";
import { countLive, deleteRows, getRow, listRaw, softDeleteStale, upsertRows } from "./rows.js";

describe("row repository", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("upserts by primary key (insert then update)", async () => {
    const tenantId = freshTenant();
    const tableId = await seedTableDef(tenantId);
    const scope = { tenantId, tableId };

    const inserted = await withTransaction((tx) =>
      upsertRows(
        tx,
        scope,
        [
          { pk: "I-1", data: { title: "a", state: "open" } },
          { pk: "I-2", data: { title: "b", state: "open" } },
        ],
        { schemaVer: 1, runId: 1 },
      ),
    );
    expect(inserted).toBe(2);

    await withTransaction((tx) =>
      upsertRows(tx, scope, [{ pk: "I-1", data: { title: "a2", state: "closed" } }], {
        schemaVer: 1,
        runId: 2,
      }),
    );

    const row = await withTransaction((tx) => getRow(tx, scope, "I-1"));
    expect(row?.data).toEqual({ title: "a2", state: "closed" });
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
  });

  it("soft-deletes and revives on re-upsert", async () => {
    const tenantId = freshTenant();
    const tableId = await seedTableDef(tenantId);
    const scope = { tenantId, tableId };

    await withTransaction((tx) =>
      upsertRows(tx, scope, [{ pk: "X", data: { v: 1 } }], { schemaVer: 1, runId: 1 }),
    );
    await withTransaction((tx) => deleteRows(tx, scope, ["X"]));
    expect(await withTransaction((tx) => getRow(tx, scope, "X"))).toBeNull();

    await withTransaction((tx) =>
      upsertRows(tx, scope, [{ pk: "X", data: { v: 2 } }], { schemaVer: 1, runId: 2 }),
    );
    const revived = await withTransaction((tx) => getRow(tx, scope, "X"));
    expect(revived?.data).toEqual({ v: 2 });
  });

  it("is idempotent on replay of the same batch", async () => {
    const tenantId = freshTenant();
    const tableId = await seedTableDef(tenantId);
    const scope = { tenantId, tableId };
    const batch = [
      { pk: "A", data: { n: 1 } },
      { pk: "B", data: { n: 2 } },
    ];
    await withTransaction((tx) => upsertRows(tx, scope, batch, { schemaVer: 1, runId: 5 }));
    await withTransaction((tx) => upsertRows(tx, scope, batch, { schemaVer: 1, runId: 5 }));
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
  });

  it("softDeleteStale removes rows not seen in the latest run", async () => {
    const tenantId = freshTenant();
    const tableId = await seedTableDef(tenantId);
    const scope = { tenantId, tableId };

    await withTransaction((tx) =>
      upsertRows(
        tx,
        scope,
        [
          { pk: "A", data: {} },
          { pk: "B", data: {} },
          { pk: "C", data: {} },
        ],
        { schemaVer: 1, runId: 1 },
      ),
    );
    // Run 2 only re-sees A and B; C is gone upstream.
    await withTransaction((tx) =>
      upsertRows(
        tx,
        scope,
        [
          { pk: "A", data: {} },
          { pk: "B", data: {} },
        ],
        { schemaVer: 1, runId: 2 },
      ),
    );
    const swept = await withTransaction((tx) => softDeleteStale(tx, scope, 2));
    expect(swept).toBe(1);
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
    expect(await withTransaction((tx) => getRow(tx, scope, "C"))).toBeNull();
  });

  it("isolates tenants by predicate and by RLS", async () => {
    const a = freshTenant();
    const b = freshTenant();
    const ta = await seedTableDef(a);
    const tb = await seedTableDef(b);

    await withTransaction((tx) =>
      upsertRows(tx, { tenantId: a, tableId: ta }, [{ pk: "1", data: { who: "a" } }], {
        schemaVer: 1,
        runId: 1,
      }),
    );
    await withTransaction((tx) =>
      upsertRows(tx, { tenantId: b, tableId: tb }, [{ pk: "1", data: { who: "b" } }], {
        schemaVer: 1,
        runId: 1,
      }),
    );

    const aRows = await withTransaction((tx) => listRaw(tx, { tenantId: a, tableId: ta }));
    expect(aRows.map((r) => r.data)).toEqual([{ who: "a" }]);

    // A's tenant with B's table id → nothing (explicit predicate).
    const cross = await withTransaction((tx) => listRaw(tx, { tenantId: a, tableId: tb }));
    expect(cross).toEqual([]);

    // Data-API path: tenant B, unscoped query, sees only its own row (RLS).
    const bUnscoped = await withTenant(b, (tx) =>
      tx.query<{ data: { who: string } }>("SELECT data FROM rows"),
    );
    expect(bUnscoped.rows).toEqual([{ data: { who: "b" } }]);
  });
});

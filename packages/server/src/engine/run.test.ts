import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { field, resetRegistry, sync, table, type SyncRef, type TableRef } from "@thirdlayer/sdk";
import { closePool, getPool, withTransaction } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant } from "../db/testing.js";
import { deployProject } from "../deploy/index.js";
import { countLive, getRow, type RowScope } from "../repo/rows.js";
import { claimLease } from "./lease.js";
import { runSync } from "./run.js";

interface Issue {
  id: string;
  title: string;
  state: string;
}

function replaceProject(getData: () => Issue[], pageSize: number): { issues: TableRef; s: SyncRef } {
  const issues = table("issues", {
    primaryKey: "id",
    schema: { id: field.text(), title: field.text(), state: field.select(["open", "closed"]) },
  });
  const s = sync("issues-sync", {
    table: issues,
    mode: "replace",
    async execute(state) {
      const page = (state as { page?: number } | undefined)?.page ?? 0;
      const data = getData();
      const start = page * pageSize;
      const slice = data.slice(start, start + pageSize);
      const hasMore = start + pageSize < data.length;
      return {
        changes: slice.map((r) => ({ type: "upsert" as const, key: r.id, values: r })),
        hasMore,
        nextState: hasMore ? { page: page + 1 } : undefined,
      };
    },
  });
  return { issues, s };
}

async function scopeFor(tenant: string, name: string): Promise<RowScope> {
  const r = await getPool().query<{ id: string }>(
    "SELECT id FROM table_definitions WHERE tenant_id = $1 AND name = $2",
    [tenant, name],
  );
  return { tenantId: tenant, tableId: r.rows[0]!.id };
}

async function readCursor(tenant: string, name: string): Promise<unknown> {
  const r = await getPool().query<{ cursor: unknown }>(
    `SELECT ss.cursor FROM sync_state ss JOIN syncs s ON s.id = ss.sync_id
      WHERE s.tenant_id = $1 AND s.name = $2`,
    [tenant, name],
  );
  return r.rows[0]?.cursor ?? null;
}

describe("runSync", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(() => {
    resetRegistry();
  });

  it("drains a multi-page replace sync", async () => {
    const tenant = freshTenant();
    const data: Issue[] = [
      { id: "1", title: "a", state: "open" },
      { id: "2", title: "b", state: "open" },
      { id: "3", title: "c", state: "closed" },
      { id: "4", title: "d", state: "open" },
      { id: "5", title: "e", state: "closed" },
    ];
    const { issues, s } = replaceProject(() => data, 2);
    await deployProject(tenant, { tables: [issues], syncs: [s] });

    const res = await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(res.status).toBe("success");
    expect(res.pages).toBe(3);
    const scope = await scopeFor(tenant, "issues");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(5);
    // Replace clears the cursor on success.
    expect(await readCursor(tenant, "issues-sync")).toBeNull();
  });

  it("reconciles rows removed upstream (replace)", async () => {
    const tenant = freshTenant();
    let data: Issue[] = [
      { id: "1", title: "a", state: "open" },
      { id: "2", title: "b", state: "open" },
      { id: "3", title: "c", state: "closed" },
    ];
    const { issues, s } = replaceProject(() => data, 10);
    await deployProject(tenant, { tables: [issues], syncs: [s] });
    await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    const scope = await scopeFor(tenant, "issues");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(3);

    data = [
      { id: "1", title: "a", state: "open" },
      { id: "3", title: "c", state: "closed" },
    ];
    const res = await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(res.status).toBe("success");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
    expect(await withTransaction((tx) => getRow(tx, scope, "2"))).toBeNull();
  });

  it("is idempotent across re-runs", async () => {
    const tenant = freshTenant();
    const data: Issue[] = [
      { id: "1", title: "a", state: "open" },
      { id: "2", title: "b", state: "closed" },
    ];
    const { issues, s } = replaceProject(() => data, 1);
    await deployProject(tenant, { tables: [issues], syncs: [s] });
    await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    const scope = await scopeFor(tenant, "issues");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
  });

  it("skips when a run is already in progress", async () => {
    const tenant = freshTenant();
    const { issues, s } = replaceProject(() => [], 2);
    const dep = await deployProject(tenant, { tables: [issues], syncs: [s] });
    await claimLease(dep.syncs[0]!.id, "other-worker");
    const res = await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(res.status).toBe("skipped");
  });

  it("incremental applies deltas and advances the persisted cursor", async () => {
    const tenant = freshTenant();
    const issues = table("issues", {
      primaryKey: "id",
      schema: { id: field.text(), title: field.text(), state: field.select(["open", "closed"]) },
    });
    const s = sync("inc", {
      table: issues,
      mode: "incremental",
      async execute(state) {
        const since = (state as { since?: string } | undefined)?.since;
        if (!since) {
          return {
            changes: [
              { type: "upsert", key: "1", values: { id: "1", title: "a", state: "open" } },
              { type: "upsert", key: "2", values: { id: "2", title: "b", state: "open" } },
            ],
            hasMore: false,
            nextState: { since: "t1" },
          };
        }
        return {
          changes: [
            { type: "upsert", key: "2", values: { id: "2", title: "b2", state: "closed" } },
            { type: "delete", key: "1" },
          ],
          hasMore: false,
          nextState: { since: "t2" },
        };
      },
    });
    await deployProject(tenant, { tables: [issues], syncs: [s] });
    const scope = await scopeFor(tenant, "issues");

    await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
    expect(await readCursor(tenant, "inc")).toEqual({ since: "t1" });

    await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(1);
    expect(await withTransaction((tx) => getRow(tx, scope, "1"))).toBeNull();
    const row2 = await withTransaction((tx) => getRow(tx, scope, "2"));
    expect(row2?.data).toEqual({ id: "2", title: "b2", state: "closed" });
    expect(await readCursor(tenant, "inc")).toEqual({ since: "t2" });
  });

  it("resumes after a mid-run failure with no loss or duplication", async () => {
    const tenant = freshTenant();
    const data: Issue[] = [
      { id: "1", title: "a", state: "open" },
      { id: "2", title: "b", state: "open" },
      { id: "3", title: "c", state: "closed" },
      { id: "4", title: "d", state: "open" },
      { id: "5", title: "e", state: "closed" },
      { id: "6", title: "f", state: "open" },
    ];
    let failOnSecondPage = true;
    const issues = table("issues", {
      primaryKey: "id",
      schema: { id: field.text(), title: field.text(), state: field.select(["open", "closed"]) },
    });
    const s = sync("flaky", {
      table: issues,
      mode: "incremental",
      async execute(state) {
        const page = (state as { page?: number } | undefined)?.page ?? 0;
        if (page === 1 && failOnSecondPage) {
          failOnSecondPage = false; // crash once, between committing page 0 and finishing page 1
          throw new Error("simulated crash mid-run");
        }
        const start = page * 2;
        const slice = data.slice(start, start + 2);
        const hasMore = start + 2 < data.length;
        return {
          changes: slice.map((r) => ({ type: "upsert" as const, key: r.id, values: r })),
          hasMore,
          nextState: hasMore ? { page: page + 1 } : undefined,
        };
      },
    });
    await deployProject(tenant, { tables: [issues], syncs: [s] });
    const scope = await scopeFor(tenant, "issues");

    // First run: page 0 commits atomically; page 1 throws → run errors, but page 0 survived
    // and the cursor advanced to it (no half-written page, no lost data).
    const r1 = await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(r1.status).toBe("error");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
    expect(await readCursor(tenant, "flaky")).toEqual({ page: 1 });

    // Re-run resumes from the saved cursor and drains the rest — no duplication of page 0.
    const r2 = await runSync({ tenantId: tenant, syncRef: s, tableRef: issues });
    expect(r2.status).toBe("success");
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(6);
  });
});

import { randomUUID } from "node:crypto";
import process from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineProject, field, resetRegistry, sync, table, type Project } from "@thirdlayer/sdk";
import { closePool } from "../db/index.js";
import { ensureTestDatabaseReady, truncateAll } from "../db/testing.js";
import { deployAndRun } from "../engine/index.js";
import { createApp } from "./app.js";

const app = createApp();

function widgetsProject(rows: { id: string; name: string }[]): Project {
  const widgets = table("widgets", { primaryKey: "id", schema: { id: field.text(), name: field.text() } });
  const s = sync("widgets-sync", {
    table: widgets,
    mode: "replace",
    schedule: "manual",
    async execute() {
      return { changes: rows.map((r) => ({ type: "upsert" as const, key: r.id, values: r })), hasMore: false };
    },
  });
  return defineProject({ tables: [widgets], syncs: [s] });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response): Promise<any> => r.json();

describe("admin API", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(async () => {
    resetRegistry();
    await truncateAll(); // exact, deterministic aggregation
  });

  it("overview aggregates tables + live rows across tenants", async () => {
    const a = randomUUID();
    const b = randomUUID();
    await deployAndRun(a, widgetsProject([{ id: "1", name: "x" }, { id: "2", name: "y" }]));
    resetRegistry();
    await deployAndRun(b, widgetsProject([{ id: "1", name: "z" }]));

    const r = await app.request("/admin/overview");
    expect(r.status).toBe(200);
    const d = await json(r);
    expect(d.totals.tenants).toBe(2);
    expect(d.totals.liveRows).toBe(3);
    const ta = d.tenants.find((t: { tenantId: string }) => t.tenantId === a);
    const tb = d.tenants.find((t: { tenantId: string }) => t.tenantId === b);
    expect(ta.tables[0]).toMatchObject({ name: "widgets", rowCount: 2, fields: { id: "text", name: "text" } });
    expect(tb.tables[0]).toMatchObject({ name: "widgets", rowCount: 1 });
  });

  it("rows endpoint returns a specific tenant's rows (sorted)", async () => {
    const a = randomUUID();
    await deployAndRun(a, widgetsProject([{ id: "1", name: "alpha" }, { id: "2", name: "beta" }]));
    const r = await app.request("/admin/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenant: a, table: "widgets", sorts: [{ property: "id", direction: "ascending" }] }),
    });
    expect(r.status).toBe(200);
    const d = await json(r);
    expect(d.results.map((x: { name: string }) => x.name)).toEqual(["alpha", "beta"]);
    expect(d.fields).toMatchObject({ id: "text", name: "text" });
    expect(d.primaryKey).toBe("id");
  });

  it("runs + syncs activity feeds are populated", async () => {
    const a = randomUUID();
    await deployAndRun(a, widgetsProject([{ id: "1", name: "x" }]));
    const runs = await json(await app.request("/admin/runs?limit=5"));
    expect(runs.runs.length).toBe(1);
    expect(runs.runs[0]).toMatchObject({ sync: "widgets-sync", status: "success", rows_upserted: 1 });
    const syncs = await json(await app.request("/admin/syncs"));
    expect(syncs.syncs.some((s: { tenant_id: string; name: string }) => s.tenant_id === a && s.name === "widgets-sync")).toBe(true);
  });

  it("enforces ADMIN_TOKEN when set", async () => {
    process.env.ADMIN_TOKEN = "secret";
    try {
      expect((await app.request("/admin/overview")).status).toBe(401);
      expect((await app.request("/admin/overview", { headers: { "x-admin-token": "secret" } })).status).toBe(200);
    } finally {
      delete process.env.ADMIN_TOKEN;
    }
  });
});

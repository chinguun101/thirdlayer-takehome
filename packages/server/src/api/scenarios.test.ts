import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool } from "../db/index.js";
import { ensureTestDatabaseReady } from "../db/testing.js";
import { createApp } from "./app.js";

const app = createApp();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response): Promise<any> => r.json();
const scenario = async (name: string): Promise<Response> =>
  app.request(`/admin/scenarios/${name}`, { method: "POST" });

describe("demo scenarios + inspection API", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("crash-resume resumes with no loss or duplication", async () => {
    const d = await json(await scenario("crash-resume"));
    expect(d.ok).toBe(true);
    expect(d.steps.at(-1).detail.liveRows).toBe(6);
  });

  it("reconcile tombstones a removed row", async () => {
    expect((await json(await scenario("reconcile"))).ok).toBe(true);
  });

  it("isolation: tenant B sees none of A's rows", async () => {
    expect((await json(await scenario("isolation"))).ok).toBe(true);
  });

  it("injection is neutralized and the table is intact", async () => {
    expect((await json(await scenario("injection"))).ok).toBe(true);
  });

  it("migration: add-field migrates, narrowing is rejected", async () => {
    expect((await json(await scenario("migration"))).ok).toBe(true);
  });

  it("unknown scenario → 404", async () => {
    expect((await scenario("nope")).status).toBe(404);
  });

  it("db browser lists physical tables with counts", async () => {
    const d = await json(await app.request("/admin/db/tables"));
    const names = d.tables.map((t: { table: string }) => t.table);
    expect(names).toContain("rows");
    expect(names).toContain("sync_state");
  });

  it("db browser returns raw rows + columns", async () => {
    const d = await json(await app.request("/admin/db/rows?limit=1"));
    expect(d.columns).toContain("data");
    expect(d.columns).toContain("last_seen_run");
  });

  it("ddl exposes the forced RLS policy + GIN index on rows", async () => {
    const d = await json(await app.request("/admin/db/rows/ddl"));
    expect(d.policies.length).toBeGreaterThan(0);
    expect(d.indexes.some((i: { indexname: string }) => i.indexname === "rows_data_gin")).toBe(true);
  });

  it("explain returns the compiled SQL + a plan", async () => {
    const r = await json(await scenario("reconcile"));
    const ex = await json(
      await app.request("/admin/explain", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenant: r.tenant, table: r.table, sorts: [{ property: "id", direction: "ascending" }] }),
      }),
    );
    expect(typeof ex.sql).toBe("string");
    expect(ex.plan.length).toBeGreaterThan(0);
  });
});

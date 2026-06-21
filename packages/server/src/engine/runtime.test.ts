import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineProject, field, resetRegistry, sync, table, type Project } from "@thirdlayer/sdk";
import { closePool, getPool, withTransaction } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant } from "../db/testing.js";
import { countLive, type RowScope } from "../repo/rows.js";
import { deployProject } from "../deploy/index.js";
import { Scheduler, deployAndRun } from "./runtime.js";

function widgetsProject(rows: { id: string; name: string }[], schedule: string): Project {
  const widgets = table("widgets", {
    primaryKey: "id",
    schema: { id: field.text(), name: field.text() },
  });
  const s = sync("widgets-sync", {
    table: widgets,
    mode: "replace",
    schedule,
    async execute() {
      return {
        changes: rows.map((r) => ({ type: "upsert" as const, key: r.id, values: r })),
        hasMore: false,
      };
    },
  });
  return defineProject({ tables: [widgets], syncs: [s] });
}

async function widgetScope(tenant: string): Promise<RowScope> {
  const r = await getPool().query<{ id: string }>(
    "SELECT id FROM table_definitions WHERE tenant_id = $1 AND name = 'widgets'",
    [tenant],
  );
  return { tenantId: tenant, tableId: r.rows[0]!.id };
}

describe("runtime", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(() => {
    resetRegistry();
  });

  it("deployAndRun deploys then runs the project's syncs", async () => {
    const tenant = freshTenant();
    const { runs } = await deployAndRun(tenant, widgetsProject([{ id: "1", name: "a" }, { id: "2", name: "b" }], "manual"));
    expect(runs[0]!.status).toBe("success");
    const scope = await widgetScope(tenant);
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(2);
  });

  it("the scheduler runs an interval sync once it is due", async () => {
    const tenant = freshTenant();
    const project = widgetsProject([{ id: "1", name: "a" }], "1h");
    await deployProject(tenant, project);

    const scheduler = new Scheduler();
    scheduler.register(tenant, project);
    await scheduler.tick(Date.now()); // lastRun starts at 0, so an hour interval is due

    const scope = await widgetScope(tenant);
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(1);
  });

  it("the scheduler ignores manual syncs", async () => {
    const tenant = freshTenant();
    const project = widgetsProject([{ id: "1", name: "a" }], "manual");
    await deployProject(tenant, project);

    const scheduler = new Scheduler();
    scheduler.register(tenant, project);
    await scheduler.tick(Date.now());

    const scope = await widgetScope(tenant);
    expect(await withTransaction((tx) => countLive(tx, scope))).toBe(0); // never auto-ran
  });
});

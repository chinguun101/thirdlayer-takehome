import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { field, resetRegistry, sync, table } from "@thirdlayer/sdk";
import { closePool, getPool } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant } from "../db/testing.js";
import { deployProject } from "./deploy.js";

function issuesProject() {
  const issues = table("issues", {
    primaryKey: "id",
    schema: {
      id: field.text(),
      title: field.text(),
      state: field.select(["open", "in_progress", "closed"]),
      comments: field.number({ indexed: true }),
      createdAt: field.datetime({ indexed: true }),
    },
  });
  const s = sync("issues-sync", {
    table: issues,
    mode: "replace",
    schedule: "15m",
    execute: async () => ({ changes: [], hasMore: false }),
  });
  return { tables: [issues], syncs: [s] };
}

describe("deployProject", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(() => {
    resetRegistry();
  });

  it("creates tables, syncs, sync_state, and expression indexes", async () => {
    const tenant = freshTenant();
    const res = await deployProject(tenant, issuesProject());

    expect(res.tables[0]).toMatchObject({ name: "issues", version: 1, created: true, migrated: false });
    expect(res.syncs[0]).toMatchObject({ name: "issues-sync", created: true });

    const st = await getPool().query<{ status: string }>(
      "SELECT status FROM sync_state WHERE sync_id = $1",
      [res.syncs[0]!.id],
    );
    expect(st.rows[0]?.status).toBe("idle");

    // Two indexed fields → two partial indexes scoped to this table_id.
    const idx = await getPool().query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_indexes
        WHERE tablename = 'rows' AND indexdef LIKE '%' || $1 || '%'`,
      [res.tables[0]!.id],
    );
    expect(Number(idx.rows[0]!.n)).toBeGreaterThanOrEqual(2);
  });

  it("is idempotent on redeploy", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const again = await deployProject(tenant, issuesProject());
    expect(again.tables[0]).toMatchObject({ version: 1, created: false, migrated: false });
    expect(again.syncs[0]).toMatchObject({ created: false });
  });

  it("bumps version and migrates on an added field", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.select(["open", "in_progress", "closed"]),
        comments: field.number({ indexed: true }),
        createdAt: field.datetime({ indexed: true }),
        assignee: field.text({ nullable: true }),
      },
    });
    const res = await deployProject(tenant, { tables: [issues], syncs: [] });
    expect(res.tables[0]).toMatchObject({ version: 2, migrated: true });
  });

  it("rejects an incompatible retype (number → boolean)", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.select(["open", "in_progress", "closed"]),
        comments: field.boolean(),
        createdAt: field.datetime({ indexed: true }),
      },
    });
    await expect(deployProject(tenant, { tables: [issues], syncs: [] })).rejects.toThrow(
      /incompatible type change/,
    );
  });

  it("rejects removing a select option", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.select(["open", "closed"]),
        comments: field.number({ indexed: true }),
        createdAt: field.datetime({ indexed: true }),
      },
    });
    await expect(deployProject(tenant, { tables: [issues], syncs: [] })).rejects.toThrow(
      /removing option/,
    );
  });

  it("widens a compatible type (select → text) with a version bump", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.text(), // was select → widen to text (read-compatible)
        comments: field.number({ indexed: true }),
        createdAt: field.datetime({ indexed: true }),
      },
    });
    const res = await deployProject(tenant, { tables: [issues], syncs: [] });
    expect(res.tables[0]).toMatchObject({ version: 2, migrated: true });
  });

  it("loosens nullability (required → nullable) with a version bump", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text({ nullable: true }), // loosen
        state: field.select(["open", "in_progress", "closed"]),
        comments: field.number({ indexed: true }),
        createdAt: field.datetime({ indexed: true }),
      },
    });
    const res = await deployProject(tenant, { tables: [issues], syncs: [] });
    expect(res.tables[0]).toMatchObject({ version: 2, migrated: true });
  });

  it("soft-removes a field with a version bump", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "id",
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.select(["open", "in_progress", "closed"]),
        comments: field.number({ indexed: true }),
        // createdAt removed
      },
    });
    const res = await deployProject(tenant, { tables: [issues], syncs: [] });
    expect(res.tables[0]).toMatchObject({ version: 2, migrated: true });
  });

  it("rejects changing the primaryKey", async () => {
    const tenant = freshTenant();
    await deployProject(tenant, issuesProject());
    resetRegistry();
    const issues = table("issues", {
      primaryKey: "title", // was "id"
      schema: {
        id: field.text(),
        title: field.text(),
        state: field.select(["open", "in_progress", "closed"]),
        comments: field.number({ indexed: true }),
        createdAt: field.datetime({ indexed: true }),
      },
    });
    await expect(deployProject(tenant, { tables: [issues], syncs: [] })).rejects.toThrow(/cannot change/i);
  });
});

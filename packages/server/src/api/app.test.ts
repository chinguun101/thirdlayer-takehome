import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { field, resetRegistry, table } from "@thirdlayer/sdk";
import { closePool } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant } from "../db/testing.js";
import { deployProject } from "../deploy/index.js";
import { createApp } from "./app.js";

const app = createApp();

async function deployIssues(tenant: string): Promise<void> {
  resetRegistry();
  const issues = table("issues", {
    primaryKey: "id",
    schema: {
      id: field.text(),
      title: field.text(),
      state: field.select(["open", "in_progress", "closed"]),
      comments: field.number({ indexed: true }),
      isUrgent: field.boolean(),
    },
  });
  await deployProject(tenant, { tables: [issues], syncs: [] });
}

async function req(
  tenant: string | null,
  method: string,
  path: string,
  opts: { body?: unknown; idem?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (tenant) headers["authorization"] = `Bearer ${tenant}`;
  if (opts.idem) headers["idempotency-key"] = opts.idem;
  return app.request(path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function body(r: Response): Promise<any> {
  return r.json();
}

describe("data API", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("health is open", async () => {
    expect((await app.request("/health")).status).toBe(200);
  });

  it("rejects unauthenticated requests", async () => {
    const r = await req(null, "POST", "/v1/tables/issues/query", { body: {} });
    expect(r.status).toBe(401);
  });

  it("404 for an unknown table", async () => {
    const r = await req(freshTenant(), "POST", "/v1/tables/nope/query", { body: {} });
    expect(r.status).toBe(404);
  });

  it("create → get → query → update → delete round-trip", async () => {
    const tenant = freshTenant();
    await deployIssues(tenant);

    let r = await req(tenant, "POST", "/v1/tables/issues/rows", {
      body: { values: { id: "I-1", title: "Bug", state: "open", comments: 3, isUrgent: true } },
    });
    expect(r.status).toBe(201);

    r = await req(tenant, "GET", "/v1/tables/issues/rows/I-1");
    expect(r.status).toBe(200);
    expect((await body(r)).state).toBe("open");

    r = await req(tenant, "POST", "/v1/tables/issues/query", {
      body: { filter: { property: "state", select: { equals: "open" } } },
    });
    expect((await body(r)).results.map((x: { id: string }) => x.id)).toEqual(["I-1"]);

    r = await req(tenant, "PATCH", "/v1/tables/issues/rows/I-1", { body: { values: { state: "closed" } } });
    expect((await body(r)).state).toBe("closed");

    r = await req(tenant, "DELETE", "/v1/tables/issues/rows/I-1");
    expect(r.status).toBe(200);
    expect((await req(tenant, "GET", "/v1/tables/issues/rows/I-1")).status).toBe(404);
  });

  it("validates against the schema (400 on a bad enum value)", async () => {
    const tenant = freshTenant();
    await deployIssues(tenant);
    const r = await req(tenant, "POST", "/v1/tables/issues/rows", {
      body: { values: { id: "X", title: "t", state: "frozen", comments: 0, isUrgent: false } },
    });
    expect(r.status).toBe(400);
  });

  it("Idempotency-Key dedups a retried create", async () => {
    const tenant = freshTenant();
    await deployIssues(tenant);
    const idem = randomUUID();
    const payload = { values: { id: "D-1", title: "t", state: "open", comments: 1, isUrgent: false } };

    const r1 = await req(tenant, "POST", "/v1/tables/issues/rows", { body: payload, idem });
    expect(r1.status).toBe(201);

    // Same key, different body → replays the original, does not apply the change.
    const r2 = await req(tenant, "POST", "/v1/tables/issues/rows", {
      body: { values: { ...payload.values, title: "CHANGED" } },
      idem,
    });
    expect((await body(r2)).title).toBe("t");

    const q = await req(tenant, "POST", "/v1/tables/issues/query", {
      body: { filter: { property: "title", text: { equals: "CHANGED" } } },
    });
    expect((await body(q)).results).toEqual([]);
  });

  it("isolates tenants over HTTP", async () => {
    const a = freshTenant();
    const b = freshTenant();
    await deployIssues(a);
    await deployIssues(b);
    await req(a, "POST", "/v1/tables/issues/rows", {
      body: { values: { id: "1", title: "a-row", state: "open", comments: 0, isUrgent: false } },
    });
    const r = await req(b, "POST", "/v1/tables/issues/query", { body: {} });
    expect((await body(r)).results).toEqual([]);
  });
});

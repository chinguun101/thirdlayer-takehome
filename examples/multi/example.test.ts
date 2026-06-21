import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, ensureTestDatabaseReady } from "@thirdlayer/server";
import project from "./project.js";

const app = createApp();
const clientFor = (tenant: string) =>
  new Client({
    apiKey: tenant,
    baseUrl: "http://test.local",
    fetch: async (url, init) => app.request(url.toString(), init),
  });

describe("example: multi-table / multi-sync project", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("deploys two tables + two syncs (replace + incremental) and serves both", async () => {
    const tenant = randomUUID();
    const { deploy, runs } = await deployAndRun(tenant, project);

    expect(deploy.tables.map((t) => t.name).sort()).toEqual(["authors", "posts"]);
    expect(runs.length).toBe(2);
    expect(runs.every((r) => r.status === "success")).toBe(true);

    const client = clientFor(tenant);
    expect((await client.query({ table: "authors" })).results.length).toBe(2);
    expect((await client.query({ table: "posts" })).results.length).toBe(3);
  });
});

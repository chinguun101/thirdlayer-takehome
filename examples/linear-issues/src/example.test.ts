import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, ensureTestDatabaseReady, runProjectSyncs } from "@thirdlayer/server";
import { __setUpstream, __upstream, project } from "./project.js";

const app = createApp();
const clientFor = (tenant: string) =>
  new Client({
    apiKey: tenant,
    baseUrl: "http://test.local",
    fetch: async (url, init) => app.request(url.toString(), init),
  });

describe("example: linear-issues (replace)", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("deploys, paginates a snapshot, serves it, and reconciles deletes", async () => {
    const tenant = randomUUID();
    const original = __upstream();
    try {
      const { runs } = await deployAndRun(tenant, project);
      expect(runs[0]!.status).toBe("success");
      expect(runs[0]!.pages).toBeGreaterThan(1); // proves multi-page pagination

      const client = clientFor(tenant);
      const all = await client.query({ table: "issues" });
      expect(all.results.length).toBe(original.length);

      // Upstream drops ISSUE-1 → the next replace run reconciles it away.
      __setUpstream(original.filter((i) => i.id !== "ISSUE-1"));
      await runProjectSyncs(tenant, project);

      await expect(client.getRow({ table: "issues", key: "ISSUE-1" })).rejects.toMatchObject({
        status: 404,
      });
      const after = await client.query({ table: "issues" });
      expect(after.results.length).toBe(original.length - 1);
    } finally {
      __setUpstream(original);
    }
  });
});

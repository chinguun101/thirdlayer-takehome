import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, ensureTestDatabaseReady, runProjectSyncs } from "@thirdlayer/server";
import { project } from "./project.js";

const app = createApp();
const clientFor = (tenant: string) =>
  new Client({
    apiKey: tenant,
    baseUrl: "http://test.local",
    fetch: async (url, init) => app.request(url.toString(), init),
  });

describe("example: github-prs (incremental)", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("applies cursor-based deltas across runs, including deletes", async () => {
    const tenant = randomUUID();
    const client = clientFor(tenant);

    const { runs } = await deployAndRun(tenant, project); // batch 1
    expect(runs[0]!.status).toBe("success");
    expect((await client.query({ table: "pullRequests" })).results.length).toBe(3);

    await runProjectSyncs(tenant, project); // batch 2: PR-2 updated, PR-1 deleted
    const after = await client.query({ table: "pullRequests" });
    expect(after.results.length).toBe(2);

    await expect(client.getRow({ table: "pullRequests", key: "PR-1" })).rejects.toMatchObject({
      status: 404,
    });
    const pr2 = await client.getRow<{ state: string; title: string; number: number }>({
      table: "pullRequests",
      key: "PR-2",
    });
    expect(pr2.state).toBe("merged");
    expect(pr2.title).toBe("Add scheduler");
    expect(pr2.number).toBe(2);
  });
});

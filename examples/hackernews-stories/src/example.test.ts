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

describe("example: hackernews-stories (incremental)", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("ingests stories and advances the id cursor across runs", async () => {
    const tenant = randomUUID();
    const client = clientFor(tenant);

    const { runs } = await deployAndRun(tenant, project); // batch 1: ids 100..102
    expect(runs[0]!.status).toBe("success");
    expect((await client.query({ table: "stories" })).results.length).toBe(3);

    await runProjectSyncs(tenant, project); // batch 2: id 103 (only ids > cursor)
    expect((await client.query({ table: "stories" })).results.length).toBe(4);

    const top = await client.query<{ title: string; score: number }>({
      table: "stories",
      sorts: [{ property: "score", direction: "descending" }],
      page_size: 1,
    });
    expect(top.results[0]!.title).toBe("Change Data Capture, explained"); // score 200
  });
});

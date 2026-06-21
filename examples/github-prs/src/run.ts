import { randomUUID } from "node:crypto";
import process from "node:process";
import { Client, TLClientError } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, migrate, runProjectSyncs } from "@thirdlayer/server";
import { project, usingRealSource } from "./project.js";

interface PrRow {
  id: string;
  number: number;
  state: string;
  title: string;
  draft: boolean;
}

async function main(): Promise<void> {
  await migrate();
  const tenant = randomUUID();
  const app = createApp();
  const client = new Client({
    apiKey: tenant,
    baseUrl: "http://demo.local",
    fetch: async (url, init) => app.request(url.toString(), init),
  });

  const real = usingRealSource();
  console.log(`source: ${real ? `real GitHub API (${process.env.GITHUB_REPO ?? "honojs/hono"})` : "mock"}`);

  console.log("→ deploy + run the github-prs incremental sync (batch 1)");
  const { runs } = await deployAndRun(tenant, project);
  console.log("  run:", runs[0]);

  const print = async (label: string) => {
    const all = await client.query<PrRow>({
      table: "pullRequests",
      sorts: [{ property: "number", direction: "ascending" }],
      page_size: 10,
    });
    console.log(`\n${label} (${all.results.length}):`);
    for (const r of all.results) {
      console.log(`  #${r.number}  ${r.state}${r.draft ? " (draft)" : ""}  ${r.title}`);
    }
  };
  await print("Pull requests after batch 1");

  console.log("\n→ run the sync again (resumes from the persisted cursor)");
  await runProjectSyncs(tenant, project);
  await print("Pull requests after batch 2");

  if (!real) {
    try {
      await client.getRow({ table: "pullRequests", key: "PR-1" });
      console.log("  PR-1 still present (unexpected)");
    } catch (err) {
      const status = err instanceof TLClientError ? err.status : "?";
      console.log(`  PR-1 fetch → HTTP ${status} (deleted upstream)`);
    }
  }

  await closePool();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

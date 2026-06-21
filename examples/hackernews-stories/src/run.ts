import { randomUUID } from "node:crypto";
import process from "node:process";
import { Client } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, migrate, runProjectSyncs } from "@thirdlayer/server";
import { project, usingRealSource } from "./project.js";

interface StoryRow {
  id: string;
  title: string;
  by: string;
  score: number;
  comments: number;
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

  console.log(`source: ${usingRealSource() ? "real Hacker News API (live, no key)" : "mock"}`);
  console.log("→ deploy + run the hackernews-stories incremental sync");
  const { runs } = await deployAndRun(tenant, project);
  console.log("  run:", runs[0]);

  const top = await client.query<StoryRow>({
    table: "stories",
    sorts: [{ property: "score", direction: "descending" }],
    page_size: 10,
  });
  console.log(`\nTop synced stories by score (${top.results.length}):`);
  for (const s of top.results) {
    console.log(`  [${s.score}] ${s.title}  — ${s.by} (${s.comments} comments)`);
  }

  console.log("\n→ run again immediately (incremental cursor → only newer ids are fetched)");
  const again = await runProjectSyncs(tenant, project);
  console.log("  run:", again[0]);

  await closePool();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

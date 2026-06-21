import { randomUUID } from "node:crypto";
import process from "node:process";
import { Client, TLClientError } from "@thirdlayer/client";
import { closePool, createApp, deployAndRun, migrate, runProjectSyncs } from "@thirdlayer/server";
import { __setUpstream, __upstream, project, usingRealSource } from "./project.js";

// Self-contained demo: runs the platform in-process and talks to it through the client SDK.
// For a "real" run instead: `npm run dev:api` in one terminal, then point the Client at it.
async function main(): Promise<void> {
  await migrate();
  const tenant = randomUUID();
  const app = createApp();
  const client = new Client({
    apiKey: tenant, // dev convenience: API key == tenant id
    baseUrl: "http://demo.local",
    fetch: async (url, init) => app.request(url.toString(), init),
  });

  console.log(`source: ${usingRealSource() ? "real Linear API (LINEAR_API_KEY set)" : "mock"}`);
  console.log("→ deploy + run the linear-issues replace sync");
  const { runs } = await deployAndRun(tenant, project);
  console.log("  run:", runs[0]);

  const open = await client.query<{ id: string; title: string; comments: number }>({
    table: "issues",
    filter: { property: "state", select: { equals: "open" } },
    sorts: [{ property: "comments", direction: "descending" }],
  });
  console.log(`\nOpen issues by comments desc (${open.results.length}):`);
  for (const r of open.results) console.log(`  ${r.id}  [${r.comments}]  ${r.title}`);

  console.log("\n→ close ISSUE-3 via the client");
  await client.updateRow({ table: "issues", key: "ISSUE-3", values: { state: "closed" } });
  const issue3 = await client.getRow<{ state: string }>({ table: "issues", key: "ISSUE-3" });
  console.log(`  ISSUE-3 is now: ${issue3.state}`);

  if (!usingRealSource()) {
    console.log("\n→ upstream drops ISSUE-1; re-run sync (replace reconciles the delete)");
    __setUpstream(__upstream().filter((i) => i.id !== "ISSUE-1"));
    await runProjectSyncs(tenant, project);
    try {
      await client.getRow({ table: "issues", key: "ISSUE-1" });
      console.log("  ISSUE-1 still present (unexpected)");
    } catch (err) {
      const status = err instanceof TLClientError ? err.status : "?";
      console.log(`  ISSUE-1 fetch → HTTP ${status} (reconciled away)`);
    }
  }

  await closePool();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

import process from "node:process";
import { Client } from "@thirdlayer/client";
import { DEMO_TENANT, parseArgs } from "./lib.js";

// Consume synced data through the typed client SDK, against the running server.
//   npm run consume -- [table] [--tenant <id>] [--url http://localhost:8787]
async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const table = positionals[0] ?? "demo_stories";
  const tenant = (flags.tenant as string) || DEMO_TENANT;
  const baseUrl = (flags.url as string) || `http://localhost:${process.env.PORT ?? 8787}`;
  const client = new Client({ apiKey: tenant, baseUrl });

  console.log(`Reading "${table}" as tenant ${tenant} via ${baseUrl}\n`);

  // filter + multi-key sort + page
  const top = await client.query<{ id: string; title: string; score: number; by: string }>({
    table,
    sorts: [{ property: "score", direction: "descending" }],
    page_size: 5,
  });
  console.log(`Top ${top.results.length} by score (has_more=${top.has_more}):`);
  for (const r of top.results) console.log(`  [${r.score}] ${r.title}  — ${r.by}`);

  // typed write round-trip
  const first = top.results[0];
  if (first) {
    console.log(`\nupdateRow("${first.id}"): score ${first.score} -> 9999`);
    await client.updateRow({ table, key: first.id, values: { score: 9999 } });
    const back = await client.getRow<{ score: number }>({ table, key: first.id });
    console.log(`  re-fetched score = ${back.score}`);
  }

  // keyset pagination across all rows
  let cursor: string | undefined;
  let count = 0;
  let pages = 0;
  for (;;) {
    const res = await client.query<{ id: string }>({
      table,
      sorts: [{ property: "score", direction: "descending" }],
      page_size: 10,
      start_cursor: cursor,
    });
    count += res.results.length;
    pages += 1;
    if (!res.has_more) break;
    cursor = res.next_cursor ?? undefined;
  }
  console.log(`\nWalked all rows via keyset cursor: ${count} rows across ${pages} page(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

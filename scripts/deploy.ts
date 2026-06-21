import process from "node:process";
import { closePool, deployProject, migrate, runProjectSyncs } from "@thirdlayer/server";
import { DEMO_TENANT, loadProject, parseArgs } from "./lib.js";

// Deploy any project file for a tenant, optionally running its syncs once.
//   npm run deploy -- <project.ts> [--tenant <id>] [--run]
//   npx tsx scripts/deploy.ts examples/demo/project.ts --run
async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const file = positionals[0];
  if (!file) {
    console.error("usage: npm run deploy -- <project.ts> [--tenant <id>] [--run]");
    process.exitCode = 1;
    return;
  }
  const tenant = (flags.tenant as string) || DEMO_TENANT;

  await migrate();
  const project = await loadProject(file);
  const res = await deployProject(tenant, project);

  console.log(`Deployed "${file}" for tenant ${tenant}`);
  for (const t of res.tables) {
    console.log(`  table ${t.name}  v${t.version}  ${t.created ? "created" : t.migrated ? "migrated" : "unchanged"}`);
  }
  for (const s of res.syncs) {
    console.log(`  sync  ${s.name}  ${s.created ? "registered" : "updated"}`);
  }

  if (flags.run) {
    console.log("Running syncs...");
    for (const r of await runProjectSyncs(tenant, project)) {
      console.log(`  ${r.sync}: ${r.status} — ${r.rowsUpserted} upserted, ${r.rowsDeleted} deleted, ${r.pages} page(s)`);
    }
  }

  console.log(`\nConsole → http://localhost:${process.env.PORT ?? 8787}/console   (deployed tenant ${tenant})`);
  await closePool();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

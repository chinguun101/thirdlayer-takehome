import process from "node:process";
import { closePool, deployProject, migrate, Scheduler } from "@thirdlayer/server";
import { DEMO_TENANT, loadProject, parseArgs } from "./lib.js";

// Autonomous worker: deploy project(s), then run their syncs on schedule, forever.
//   npm run worker -- <project.ts> [...more] [--tenant <id>] [--every-ms <n>]
//   npx tsx scripts/worker.ts examples/demo/project.ts
async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  if (positionals.length === 0) {
    console.error("usage: npm run worker -- <project.ts> [...more] [--tenant <id>] [--every-ms <n>]");
    process.exitCode = 1;
    return;
  }
  const tenant = (flags.tenant as string) || DEMO_TENANT;
  const everyMs = Number(flags["every-ms"]) || 10_000;

  await migrate();
  const scheduler = new Scheduler();
  for (const file of positionals) {
    const project = await loadProject(file);
    await deployProject(tenant, project);
    scheduler.register(tenant, project);
    console.log(`Registered [${project.syncs.map((s) => s.name).join(", ")}] for tenant ${tenant}`);
  }

  await scheduler.tick(Date.now()); // first run immediately
  scheduler.start(everyMs);
  console.log(`\nScheduler running (checking every ${everyMs}ms; each sync fires on its own schedule).`);
  console.log(`Console → http://localhost:${process.env.PORT ?? 8787}/console   (deployed tenant ${tenant})`);
  console.log("Ctrl-C to stop.");

  const shutdown = (): void => {
    scheduler.stop();
    void closePool().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

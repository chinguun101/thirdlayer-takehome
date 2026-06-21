import { parseSchedule } from "@thirdlayer/sdk";
import type { Project, SyncRef, TableRef } from "@thirdlayer/sdk";
import { deployProject, type DeployResult } from "../deploy/index.js";
import { runSync, type RunResult } from "./run.js";

export interface SyncRunSummary extends RunResult {
  sync: string;
}

/** Run every sync in a project to completion (resolving each sync's table). */
export async function runProjectSyncs(
  tenantId: string,
  project: Project,
  opts: { workerId?: string } = {},
): Promise<SyncRunSummary[]> {
  const tableByName = new Map(project.tables.map((t) => [t.name, t]));
  const out: SyncRunSummary[] = [];
  for (const s of project.syncs) {
    const tableRef = tableByName.get(s.tableName);
    if (!tableRef) throw new Error(`sync "${s.name}" references unknown table "${s.tableName}"`);
    out.push({ sync: s.name, ...(await runSync({ tenantId, syncRef: s, tableRef, workerId: opts.workerId })) });
  }
  return out;
}

/** Deploy a project, then run all its syncs once — the common "deploy & run" path. */
export async function deployAndRun(
  tenantId: string,
  project: Project,
  opts: { workerId?: string } = {},
): Promise<{ deploy: DeployResult; runs: SyncRunSummary[] }> {
  const deploy = await deployProject(tenantId, project);
  const runs = await runProjectSyncs(tenantId, project, opts);
  return { deploy, runs };
}

interface ScheduledEntry {
  tenantId: string;
  syncRef: SyncRef;
  tableRef: TableRef;
  intervalMs: number;
  lastRun: number;
}

/**
 * A minimal in-process scheduler for interval syncs (Spec §4.1). `manual` syncs are never
 * registered — they run only on explicit trigger. Mutual exclusion + crash-safety live in the
 * engine (lease/fence), so the scheduler only has to decide *when* to fire. In production this
 * would be a durable runtime (Trigger.dev/Inngest) — see the landscape doc.
 */
export class Scheduler {
  readonly #entries: ScheduledEntry[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;

  register(tenantId: string, project: Project): void {
    const tableByName = new Map(project.tables.map((t) => [t.name, t]));
    for (const s of project.syncs) {
      const parsed = parseSchedule(s.schedule);
      const tableRef = tableByName.get(s.tableName);
      if (parsed.kind !== "interval" || parsed.intervalMs === undefined || !tableRef) continue;
      this.#entries.push({ tenantId, syncRef: s, tableRef, intervalMs: parsed.intervalMs, lastRun: 0 });
    }
  }

  /** Run every entry whose interval has elapsed by `now` (epoch ms). */
  async tick(now: number): Promise<void> {
    for (const e of this.#entries) {
      if (now - e.lastRun < e.intervalMs) continue;
      e.lastRun = now;
      try {
        await runSync({ tenantId: e.tenantId, syncRef: e.syncRef, tableRef: e.tableRef });
      } catch (err) {
        console.error(`[scheduler] sync "${e.syncRef.name}" failed:`, err);
      }
    }
  }

  start(everyMs = 30_000): void {
    if (this.#timer) return;
    // Not unref'd: the timer should keep a standalone worker process alive.
    this.#timer = setInterval(() => void this.tick(Date.now()), everyMs);
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }
}

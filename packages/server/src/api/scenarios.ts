import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { defineProject, field, resetRegistry, serializeSchema, sync, table } from "@thirdlayer/sdk";
import { withTenant, withTransaction } from "../db/index.js";
import { deployProject } from "../deploy/index.js";
import { runSync } from "../engine/index.js";
import { queryRows } from "../query/index.js";
import { countLive, getRow, upsertRows, type RowScope } from "../repo/rows.js";
import { mapError } from "./errors.js";

type Env = { Variables: { tenant: string } };

interface Step {
  seq: number;
  phase: string;
  label: string;
  status: "ok" | "error" | "info";
  detail?: Record<string, unknown>;
}
interface ScenarioResult {
  scenario: string;
  ok: boolean;
  summary: string;
  decision: string; // the "why" the console surfaces beside the run
  tenant: string;
  table: string;
  steps: Step[];
}

class Trace {
  readonly steps: Step[] = [];
  add(phase: string, label: string, status: Step["status"] = "info", detail?: Record<string, unknown>): void {
    this.steps.push({ seq: this.steps.length + 1, phase, label, status, ...(detail ? { detail } : {}) });
  }
}

const cursorOf = (tenant: string, syncName: string): Promise<unknown> =>
  withTransaction((tx) =>
    tx
      .query<{ cursor: unknown }>(
        `SELECT ss.cursor FROM sync_state ss JOIN syncs s ON s.id = ss.sync_id
          WHERE s.tenant_id = $1 AND s.name = $2`,
        [tenant, syncName],
      )
      .then((r) => r.rows[0]?.cursor ?? null),
  );

// ───────────────────────── crash & resume ─────────────────────────
async function crashResume(): Promise<ScenarioResult> {
  const t = new Trace();
  const tenant = randomUUID();
  const data = ["a", "b", "c", "d", "e", "f"].map((title, i) => ({ id: String(i + 1), title }));
  let fail = true;
  const tbl = table("flaky_demo", { primaryKey: "id", schema: { id: field.text(), title: field.text() } });
  const s = sync("flaky-demo", {
    table: tbl,
    mode: "incremental",
    async execute(state) {
      const page = (state as { page?: number } | undefined)?.page ?? 0;
      if (page === 1 && fail) {
        fail = false; // crash once, after page 0 has already committed
        throw new Error("simulated crash mid-run");
      }
      const start = page * 2;
      const slice = data.slice(start, start + 2);
      const hasMore = start + 2 < data.length;
      return {
        changes: slice.map((r) => ({ type: "upsert" as const, key: r.id, values: r })),
        hasMore,
        nextState: hasMore ? { page: page + 1 } : undefined,
      };
    },
  });
  const dep = await deployProject(tenant, defineProject({ tables: [tbl], syncs: [s] }));
  const scope: RowScope = { tenantId: tenant, tableId: dep.tables[0]!.id };
  t.add("deploy", 'table "flaky_demo" created', "ok", { tableId: scope.tableId });

  const r1 = await runSync({ tenantId: tenant, syncRef: s, tableRef: tbl });
  const live1 = await withTransaction((tx) => countLive(tx, scope));
  t.add("run #1", `page 0 committed, page 1 crashed → ${r1.status}`, "error", {
    liveRows: live1,
    cursor: await cursorOf(tenant, "flaky-demo"),
  });

  const r2 = await runSync({ tenantId: tenant, syncRef: s, tableRef: tbl });
  const live2 = await withTransaction((tx) => countLive(tx, scope));
  t.add("run #2", `resumed from saved cursor → ${r2.status}`, r2.status === "success" ? "ok" : "error", {
    liveRows: live2,
    cursor: await cursorOf(tenant, "flaky-demo"),
  });

  const ok = r2.status === "success" && live2 === 6;
  t.add("verify", ok ? "6 rows — no loss, no duplication" : "unexpected outcome", ok ? "ok" : "error", { liveRows: live2 });
  return {
    scenario: "crash-resume",
    ok,
    summary: `${live2}/6 rows after a mid-run crash`,
    decision:
      "Each page's data AND the cursor advance commit in one fenced transaction. Crash before commit → replay the page (idempotent upsert by PK); after commit → cursor moved, no double-apply. Exactly-once-looking, no 2PC.",
    tenant,
    table: "flaky_demo",
    steps: t.steps,
  };
}

// ───────────────────────── replace reconciliation ─────────────────────────
async function reconcile(): Promise<ScenarioResult> {
  const t = new Trace();
  const tenant = randomUUID();
  let data = [
    { id: "1", title: "alpha" },
    { id: "2", title: "beta" },
    { id: "3", title: "gamma" },
  ];
  const tbl = table("reconcile_demo", { primaryKey: "id", schema: { id: field.text(), title: field.text() } });
  const s = sync("reconcile-demo", {
    table: tbl,
    mode: "replace",
    async execute() {
      return { changes: data.map((r) => ({ type: "upsert" as const, key: r.id, values: r })), hasMore: false };
    },
  });
  const dep = await deployProject(tenant, defineProject({ tables: [tbl], syncs: [s] }));
  const scope: RowScope = { tenantId: tenant, tableId: dep.tables[0]!.id };

  await runSync({ tenantId: tenant, syncRef: s, tableRef: tbl });
  t.add("run #1", `full snapshot synced (${await withTransaction((tx) => countLive(tx, scope))} rows)`, "ok");

  data = data.filter((r) => r.id !== "2");
  t.add("upstream", 'row "2" disappears upstream', "info");

  await runSync({ tenantId: tenant, syncRef: s, tableRef: tbl });
  const gone = await withTransaction((tx) => getRow(tx, scope, "2"));
  const live = await withTransaction((tx) => countLive(tx, scope));
  const ok = gone === null && live === 2;
  t.add("run #2", `replace reconciled: "2" tombstoned, ${live} rows live`, ok ? "ok" : "error", { row2_present: gone !== null });
  return {
    scenario: "reconcile",
    ok,
    summary: `row "2" soft-deleted; ${live} rows remain`,
    decision:
      "Replace tags every upserted row with the run id, then on the final page soft-deletes rows whose last_seen_run < this run — a set-difference tombstone sweep (log compaction). Only a completed run reconciles.",
    tenant,
    table: "reconcile_demo",
    steps: t.steps,
  };
}

// ───────────────────────── tenant isolation (RLS) ─────────────────────────
async function isolation(): Promise<ScenarioResult> {
  const t = new Trace();
  const a = randomUUID();
  const b = randomUUID();
  const tbl = table("isolation_demo", { primaryKey: "id", schema: { id: field.text(), secret: field.text() } });
  const depA = await deployProject(a, defineProject({ tables: [tbl], syncs: [] }));
  await deployProject(b, defineProject({ tables: [tbl], syncs: [] }));
  const scopeA: RowScope = { tenantId: a, tableId: depA.tables[0]!.id };

  await withTenant(a, (tx) => upsertRows(tx, scopeA, [{ pk: "x", data: { id: "x", secret: "tenant-A-only" } }], { schemaVer: 1, runId: 0 }));
  t.add("write", "tenant A writes a secret row", "ok", { tenant: a.slice(0, 8) });

  // Tenant B runs an UNSCOPED scan of A's table_id — RLS must return nothing.
  const bSeesA = await withTenant(b, (tx) =>
    tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM rows WHERE table_id = $1`, [scopeA.tableId]).then((r) => Number(r.rows[0]!.n)),
  );
  t.add("tenant B", `B's unscoped scan sees ${bSeesA} of A's rows (RLS blocks it)`, bSeesA === 0 ? "ok" : "error", {
    rowsVisibleToB: bSeesA,
  });

  // The privileged control plane legitimately sees across tenants.
  const adminSeesA = await withTransaction((tx) =>
    tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM rows WHERE table_id = $1 AND deleted_at IS NULL`, [scopeA.tableId]).then((r) => Number(r.rows[0]!.n)),
  );
  t.add("control plane", `the privileged role sees ${adminSeesA} (cross-tenant, by design)`, "info");

  const ok = bSeesA === 0 && adminSeesA === 1;
  return {
    scenario: "isolation",
    ok,
    summary: `tenant B sees 0 of A's rows; control plane sees ${adminSeesA}`,
    decision:
      "Primary guard is the explicit tenant_id predicate. RLS is the backstop — and because superusers bypass FORCE, the data API drops to a non-superuser role (SET LOCAL ROLE) so the policy actually binds.",
    tenant: a,
    table: "isolation_demo",
    steps: t.steps,
  };
}

// ───────────────────────── injection-safety ─────────────────────────
async function injection(): Promise<ScenarioResult> {
  const t = new Trace();
  const tenant = randomUUID();
  const tbl = table("injection_demo", { primaryKey: "id", schema: { id: field.text(), title: field.text() } });
  const dep = await deployProject(tenant, defineProject({ tables: [tbl], syncs: [] }));
  const scope: RowScope = { tenantId: tenant, tableId: dep.tables[0]!.id };
  await withTenant(tenant, (tx) => upsertRows(tx, scope, [{ pk: "1", data: { id: "1", title: "real row" } }], { schemaVer: 1, runId: 0 }));
  const schema = serializeSchema(tbl.schema);

  const payload = "x'; DROP TABLE rows; --";
  t.add("attack", `filter title = ${JSON.stringify(payload)}`, "info");
  const malicious = await withTenant(
    tenant,
    (tx) => queryRows(tx, scope, schema, { filter: { property: "title", text: { equals: payload } } }),
    { isolation: "repeatable read" },
  );
  t.add("result", `${malicious.results.length} rows matched (treated as a literal)`, "ok", { matched: malicious.results.length });

  const intact = await withTenant(tenant, (tx) => queryRows(tx, scope, schema, {}), { isolation: "repeatable read" });
  const ok = malicious.results.length === 0 && intact.results.length === 1;
  t.add("verify", `table intact — ${intact.results.length} row still present`, ok ? "ok" : "error", { liveRows: intact.results.length });
  return {
    scenario: "injection",
    ok,
    summary: "injection matched 0 rows; table intact",
    decision:
      "Every filter value is a bound parameter ($N); only the field name is interpolated, and it is charset-validated and must exist in the schema. The payload is data, never SQL.",
    tenant,
    table: "injection_demo",
    steps: t.steps,
  };
}

// ───────────────────────── schema migration ─────────────────────────
async function migration(): Promise<ScenarioResult> {
  const t = new Trace();
  const tenant = randomUUID();
  const v1 = table("migration_demo", { primaryKey: "id", schema: { id: field.text(), score: field.number() } });
  const d1 = await deployProject(tenant, defineProject({ tables: [v1], syncs: [] }));
  t.add("deploy v1", `created at version ${d1.tables[0]!.version}`, "ok");

  resetRegistry();
  const v2 = table("migration_demo", {
    primaryKey: "id",
    schema: { id: field.text(), score: field.number(), note: field.text({ nullable: true }) },
  });
  const d2 = await deployProject(tenant, defineProject({ tables: [v2], syncs: [] }));
  t.add("add field", `+note → migrated to v${d2.tables[0]!.version} (metadata-only, no rewrite)`, d2.tables[0]!.migrated ? "ok" : "info");

  resetRegistry();
  const v3 = table("migration_demo", { primaryKey: "id", schema: { id: field.text(), score: field.boolean() } });
  let rejected = false;
  let message = "";
  try {
    await deployProject(tenant, defineProject({ tables: [v3], syncs: [] }));
  } catch (err) {
    rejected = true;
    message = (err as Error).message.split("\n").slice(0, 2).join(" ");
  }
  t.add("narrow type", `number → boolean ${rejected ? "REJECTED" : "accepted"}`, rejected ? "ok" : "error", { error: message });

  const ok = d2.tables[0]!.version === 2 && rejected;
  return {
    scenario: "migration",
    ok,
    summary: "add-field migrated to v2; narrowing rejected",
    decision:
      "Schema is metadata, so additive/widening changes are metadata-only + a version bump (old rows get the default at read). Narrowing, dropping enum options, or tightening nullability are rejected unless you supply a transform.",
    tenant,
    table: "migration_demo",
    steps: t.steps,
  };
}

// ───────────────────────── live sync (real Hacker News) ─────────────────────────
async function syncLive(): Promise<ScenarioResult> {
  const t = new Trace();
  const tenant = randomUUID();
  const stories = table("live_stories", {
    primaryKey: "id",
    schema: { id: field.text(), title: field.text(), by: field.text(), score: field.number({ indexed: true }), time: field.datetime({ indexed: true }) },
  });
  const HN = "https://hacker-news.firebaseio.com/v0";
  interface HnItem { id: number; type?: string; title?: string; by?: string; score?: number; time?: number }
  const s = sync("live-hn", {
    table: stories,
    mode: "incremental",
    async execute(state) {
      const since = (state as { since?: number } | undefined)?.since ?? 0;
      const ids = (await (await fetch(`${HN}/newstories.json`)).json()) as number[];
      const fresh = ids.filter((id) => id > since).slice(0, 12);
      const items = await Promise.all(fresh.map(async (id) => (await (await fetch(`${HN}/item/${id}.json`)).json()) as HnItem | null));
      const changes = items
        .filter((it): it is HnItem => it != null && it.type === "story")
        .map((it) => ({
          type: "upsert" as const,
          key: String(it.id),
          values: { id: String(it.id), title: it.title ?? "", by: it.by ?? "", score: it.score ?? 0, time: new Date((it.time ?? 0) * 1000).toISOString() },
        }));
      return { changes, hasMore: false, nextState: { since: fresh.length ? Math.max(since, ...fresh) : since } };
    },
  });
  const dep = await deployProject(tenant, defineProject({ tables: [stories], syncs: [s] }));
  const scope: RowScope = { tenantId: tenant, tableId: dep.tables[0]!.id };
  t.add("deploy", 'table "live_stories" created', "ok");
  const r = await runSync({ tenantId: tenant, syncRef: s, tableRef: stories });
  const live = await withTransaction((tx) => countLive(tx, scope));
  t.add("run", `pulled ${r.rowsUpserted} live Hacker News stories → ${r.status}`, r.status === "success" ? "ok" : "error", {
    liveRows: live,
    cursor: await cursorOf(tenant, "live-hn"),
  });
  return {
    scenario: "sync-live",
    ok: r.status === "success",
    summary: `${live} live HN stories synced`,
    decision:
      "Same engine — incremental cursor (HN ids are monotonic), resumable pagination, idempotent upsert — against a real public API with no key.",
    tenant,
    table: "live_stories",
    steps: t.steps,
  };
}

const SCENARIOS: Record<string, () => Promise<ScenarioResult>> = {
  "crash-resume": crashResume,
  reconcile,
  isolation,
  injection,
  migration,
  "sync-live": syncLive,
};

/** Server-side demo scenarios; each returns a step trace + the decision it demonstrates. */
export function registerScenarioRoutes(app: Hono<Env>): void {
  app.get("/admin/scenarios", (c) => c.json({ scenarios: Object.keys(SCENARIOS) }));
  app.post("/admin/scenarios/:name", async (c) => {
    const name = c.req.param("name");
    const fn = SCENARIOS[name];
    if (!fn) return c.json({ error: `unknown scenario "${name}"` }, 404);
    try {
      resetRegistry(); // scenarios re-declare tables on each run
      return c.json(await fn());
    } catch (err) {
      return mapError(c, err);
    }
  });
}

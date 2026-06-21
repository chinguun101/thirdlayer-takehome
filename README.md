# ThirdLayer

A multi-tenant platform + TypeScript SDK: a developer declares flexible **tables** and scheduled **syncs**, deploys a project, and the platform owns the rest — creating and migrating tables, running syncs with resumable pagination, persisting data and state, and serving it back through a typed REST API + client SDK. **One Postgres, no schema-per-tenant.**

> **Mental model:** a synced table is a *log-compacted, CDC-style projection* of an upstream system of record. When timeliness and correctness conflict, ThirdLayer chooses **integrity over timeliness**.

**Status:** implemented end-to-end. **82 tests** (unit + integration + correctness + isolation) pass against a real Postgres; `typecheck` and `build` are clean.

Design docs live in [`../design/`](../design): [Spec](../design/ThirdLayer-Design-Spec.md) · [Rationale (DDIA-grounded)](../design/ThirdLayer-Design-Rationale_Storage-and-Sync.md) · [Build Plan](../design/ThirdLayer-Build-Plan.md). Contributor invariants are in [`CLAUDE.md`](CLAUDE.md).

## Define → deploy → query

**1. Declare** a project — a typed table and a resumable sync — with the SDK:

```ts
import { defineProject, field, sync, table } from "@thirdlayer/sdk";

const stories = table("stories", {
  primaryKey: "id",
  schema: {
    id:    field.text(),
    title: field.text(),
    score: field.number({ indexed: true }),
    url:   field.text({ nullable: true }),
    time:  field.datetime({ indexed: true }),
  },
});

const pull = sync("pull-stories", {
  table: stories,
  mode: "incremental",                  // or "replace" — reconciles upstream deletes
  schedule: "30s",                      // or "manual"
  async execute(state: { since?: number } | undefined) {
    const page = await fetchPage(state?.since ?? 0);           // ← your source call
    return {
      changes: page.items.map((s) => ({ type: "upsert", key: s.id, values: s })),
      hasMore: page.hasMore,            // platform re-invokes execute() until false
      nextState: { since: page.maxId }, // persisted cursor, carried to the next run
    };
  },
});

export default defineProject({ tables: [stories], syncs: [pull] });
```

> Full runnable version — live Hacker News, no API key: [`examples/demo/project.ts`](examples/demo/project.ts).

**2. Deploy** it — the platform diffs the schema, builds indexes, registers the sync, and (with `--run`) executes it once:

```bash
npm run deploy -- examples/demo/project.ts --run
```

**3. Query** the data through the typed client — a Notion-style filter DSL that compiles to *parameterized* SQL:

```ts
import { Client } from "@thirdlayer/client";

const tl = new Client({ apiKey: tenantId });    // the API key identifies the tenant
const { results, next_cursor } = await tl.query({
  table: "stories",
  filter: { property: "score", number: { gt: 100 } },
  sorts:  [{ property: "time", direction: "descending" }],
  page_size: 20,
});
```

Run a project continuously on its schedule with `npm run worker -- <project>`, or read rows from the terminal with `npm run consume -- <table> --tenant <id>`.

## Quickstart

```bash
npm install
npm run db:up        # Postgres in docker (POSTGRES_PORT, default 5432)
cp .env.example .env # set DATABASE_URL (+ POSTGRES_PORT if 5432 is taken)
npm run migrate
npm test

# see it work end-to-end (deploy → paginated sync → query/update via the client):
npx tsx examples/hackernews-stories/src/run.ts  # incremental, LIVE Hacker News (no key needed)
npx tsx examples/linear-issues/src/run.ts       # replace mode, reconciliation (LINEAR_API_KEY → real, else mock)
npx tsx examples/github-prs/src/run.ts          # incremental, cursor + deletes (GITHUB_TOKEN → real, else mock)

npm run dev:api      # serve the REST API + demo console on :8787
```

### See it run — the console

Open **http://localhost:8787/console** — a driveable control room. Run a scenario (**crash & resume**, **reconcile**, **tenant isolation**, **SQL injection**, **schema migration**, **live sync**) and watch the pipeline animate each step, with the verdict it proves on the side. Switch tabs to inspect the **raw Postgres** tables (rows / DDL / indexes / RLS), `EXPLAIN` plans, and live **sync runs + cursor/lease** state — all cross-tenant, under one roof.

> The console is backed by a read-only `/admin/*` API that is **cross-tenant and bypasses RLS by design**. It's open when `ADMIN_TOKEN` is unset (local demo); set `ADMIN_TOKEN` before exposing the server anywhere non-local.

## Architecture

```
developer project (TS)         platform (@thirdlayer/server)                 Postgres (shared)
┌──────────────────┐  deploy  ┌───────────────────────────────┐            ┌──────────────────┐
│ table()/field()  │ ───────► │ deploy: diff schema, index,    │ ─────────► │ table_definitions│
│ sync({execute})  │          │   register syncs               │            │ syncs, sync_state│
└──────────────────┘          │ engine: lease+fence → paginate │ ─────────► │ rows (jsonb)     │
                              │   → fenced apply (data+cursor) │            │ sync_runs        │
 end user / app ◄─ client ────┤ data API: filter→SQL, keyset,  │ ◄────────► │ idempotency_keys │
                  (REST)       │   CRUD, idempotency            │            └──────────────────┘
                              └───────────────────────────────┘
```

- **`@thirdlayer/sdk`** — `field.*` (typed inference), `table()`, `sync()`, `defineProject()`, Zod validators.
- **`@thirdlayer/server`** — deploy + schema migration, the crash-safe sync engine, the data REST API, and the read-only admin API behind `/console`.
- **`@thirdlayer/client`** — typed `query/getRow/createRow/updateRow/deleteRow` with auto-idempotent retry.

Storage is a **hybrid**: fixed governance columns + a `data jsonb` payload in one shared `rows` table keyed by `(tenant_id, table_id, pk)`. The declared schema is **metadata** (schema-on-read), so additive migrations rewrite no rows. Per-table expression indexes (numeric / datetime) and a GIN index (`jsonb_path_ops`) back the filter DSL; reads are keyset-paginated.

## Correctness properties (each covered by a test)

| Property | Mechanism | Where |
|---|---|---|
| Tenant isolation | mandatory `tenant_id` predicate **+** RLS enforced via `SET LOCAL ROLE` | `db/db.test`, `repo/rows.test`, `api/app.test` |
| Idempotent apply | upsert-by-PK; replay is a no-op | `engine/run.test`, `repo/rows.test` |
| Crash-safety | data changes **+** cursor advance commit in one transaction | `engine/run.test` |
| No double-run / fencing | atomic lease claim + monotonic `lease_epoch` gating every write | `engine/lease.test`, `engine/run.test` |
| Replace reconciliation | `last_seen_run` soft-delete sweep, final page only | `engine/run.test`, examples |
| Incremental cursor | persisted per page, carried forward | `engine/run.test`, examples |
| Query safety | fully parameterized filter→SQL; injection neutralized | `query/query.test` |
| Stable pagination | multi-key sort + `pk`-terminated keyset cursor | `query/query.test` |
| Idempotent API writes | `Idempotency-Key` dedup via `idempotency_keys` | `api/app.test` |
| Schema migration | add/widen/loosen = metadata-only + version bump; narrowing rejected | `deploy/deploy.test` |

## Key decisions & trade-offs

Grounded decisions (storage, sync, tenancy, concurrency, durability) are argued in the [Rationale](../design/ThirdLayer-Design-Rationale_Storage-and-Sync.md). Choices made/sharpened during implementation:

- **No ORM — raw parameterized `pg`.** The grade rests on JSONB queries, fencing, isolation levels, and keyset pagination; raw SQL keeps those legible. Trade-off: more hand-written SQL, no compile-time table types (mitigated by tests + the parameterized compiler).
- **RLS made real via a role-drop.** Superusers/owners bypass RLS even with `FORCE`, so the data-API path runs `SET LOCAL ROLE thirdlayer_app` (non-superuser); the explicit predicate stays the primary guard. The trusted control plane (deploy/scheduler/apply) stays superuser for cross-tenant work.
- **Writes permissive, reads strict.** `execute()` accepts `string` for `select` fields (validated at runtime by Zod), matching loosely-typed upstreams; query results are strictly typed.
- **datetime compared/sorted as text.** ISO-8601 (UTC) sorts lexicographically and a text expression is `IMMUTABLE` (so it can back an index); `::timestamptz` is only `STABLE`. Assumes normalized ISO timestamps.
- **In-place tombstone reconciliation** (soft delete + `last_seen_run`), not build-and-swap — one table serves both modes; deletes are retained for auditability/recovery, at the cost of a `deleted_at IS NULL` read filter.
- **Hand-rolled lease/fencing in Postgres** rather than a durable runtime (Trigger.dev/Inngest) — to demonstrate the mechanism; noted as a build-vs-buy line.

## Deferred (see Spec §9)

Sandboxing untrusted `execute` code; cross-table atomic syncs; data retention/right-to-deletion; build-and-swap for large rebuilds; cron schedules (interval + manual are implemented); a real API-key store (the demo treats the API key as the tenant id).

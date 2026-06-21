# CLAUDE.md — ThirdLayer

Guidance for AI agents (and humans) working in this repo. **Read this first**, then the design docs.

## What this is

ThirdLayer is a multi-tenant platform + TypeScript SDK. Developers declare flexible-schema **tables** and scheduled **syncs**; the platform creates/migrates the tables, runs the syncs with resumable pagination, and serves the data through a typed REST API + client SDK. Single Postgres, **no schema-per-tenant**.

Core mental model: **a synced table is a log-compacted, CDC-style projection of an upstream system of record.** When trade-offs arise, optimize for **integrity over timeliness**.

## Read first

Design docs live in `../design/`:

- `../design/ThirdLayer-Design-Spec.md` — concrete spec (schema, SDK, API, algorithms). Source of truth for *what* to build.
- `../design/ThirdLayer-Design-Rationale_Storage-and-Sync.md` — *why* each decision (DDIA-grounded).
- `../design/ThirdLayer-Build-Plan.md` — phased task breakdown.
- `docs/sdk-instructions/` — per-tool/SDK usage guides (see that folder's `README.md`).

## Non-negotiable invariants

Do not violate these in any change:

1. **Tenant scoping** — every query includes `tenant_id` (+ `table_id`); RLS is the backstop, never the only guard. No cross-tenant reads/writes. No schema-per-tenant.
2. **Idempotent apply** — sync changes are full-value upsert/delete **by primary key**; re-running a run is a no-op. Never read-modify-write a row in the apply path.
3. **Atomic + fenced** — apply changes and advance the sync cursor in **one** transaction, gated by the lease/fencing token. A crash must never lose or double-apply data.
4. **Parameterized SQL only** — the filter→SQL compiler never concatenates user input. multiSelect membership uses JSONB containment (`@>`), not `?` (the GIN index is `jsonb_path_ops`).
5. **Keyset pagination**, never `OFFSET`; sort tuples end in `pk` for stability.
6. **Schema-on-read storage** — flexible fields live in `data jsonb`; the declared schema is metadata. Additive migrations are metadata-only (no rewrite); reject narrowing type changes.

## Repo layout

- `packages/sdk` — authoring SDK: `field`, `table`, `sync`, `defineProject`, Zod validators
- `packages/client` — typed client over the data REST API (fetch + retry-with-idempotency-key)
- `packages/server` — the platform:
  - `db/` — pool, `withTransaction`/`withTenant` (RLS role-drop), migration runner, test harness
  - `repo/` — tenant-scoped row store (upsert/soft-delete/getRow/listRaw/patch + stale sweep)
  - `schema/` — shared field→SQL expression + identifier validation
  - `deploy/` — schema diff/migration + expression indexes + project registration
  - `engine/` — lease/fencing, the fenced apply loop, replace reconciliation, `deployAndRun`, `Scheduler`
  - `query/` — filter DSL → parameterized SQL, multi-key sort + keyset cursor pagination
  - `api/` — Hono server, auth, idempotency, table resolution, CRUD routes; read-only cross-tenant admin API + the `/console` demo control room (scenario runner, raw-DB & `EXPLAIN` inspection)
- `examples/` — runnable projects (each a `src/run.ts`): `linear-issues` (replace), `github-prs` (incremental), `hackernews-stories` (incremental, live & no-key), plus `demo` and `multi`

## Conventions

- Language / runtime: **TypeScript** (ESM, `NodeNext`), **Node ≥ 20** (tested on 22); `tsx` for dev/scripts.
- Monorepo: **npm workspaces** (no pnpm/turbo). Build via `tsc -b` project references; tests/typecheck resolve `@thirdlayer/*` to source.
- Query layer: **raw `pg` + hand-written parameterized SQL** — deliberately **no ORM** (the JSONB/fencing/isolation/keyset SQL is the point; an ORM would obscure it). See `docs/sdk-instructions/postgres.md`.
- Validation: **Zod**, compiled from the declared schema at the write boundary.
- HTTP: **Hono** (+ `@hono/node-server`).
- Tests: **Vitest** against a real Postgres (`*_test` DB auto-created); per-test isolation via fresh tenant UUIDs.
- Lint/format: none configured — `tsc` strict (incl. `noUncheckedIndexedAccess`) is the gate.

## Commands

```bash
npm install
npm run db:up        # Postgres via docker compose (host port from POSTGRES_PORT, default 5432)
npm run migrate      # apply packages/server/migrations/*.sql to $DATABASE_URL
npm test             # vitest (needs Postgres up + migrated)
npm run typecheck    # tsc --noEmit across packages + examples
npm run build        # tsc -b → dist/ per package
npm run dev:api      # serve the data REST API (PORT, default 8787)

# run an example end-to-end (in-process platform + client):
npx tsx examples/linear-issues/src/run.ts
npx tsx examples/github-prs/src/run.ts
```

> Local note: on this machine Postgres runs on **55432** (5432/5433 were taken); `.env` sets `POSTGRES_PORT=55432`. A fresh checkout defaults to 5432.

## Adding a library? Capture its usage

When you introduce a dependency (ORM, framework, source SDK), add `docs/sdk-instructions/<tool>.md` distilled from the vendor's official docs / `llms.txt`, and link it under **Conventions** above. This keeps every agent session using the SDK the vendor-correct way (versions drift — don't rely on training memory). See `docs/sdk-instructions/README.md`.

Vendor **MCP servers** and installable **skills** are added via **Settings → Capabilities**, not committed here.

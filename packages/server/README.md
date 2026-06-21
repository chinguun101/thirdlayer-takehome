# @thirdlayer/server — platform

Deploy handler, sync engine, scheduler, and the data API. Owns the Postgres schema (Spec §4–6). **Implemented.**

- **`db/`** — pool, `withTransaction` / `withTenant` (RLS role-drop), raw-SQL migration runner, test harness.
- **`repo/`** — tenant-scoped row store: batch upsert (`ON CONFLICT`), soft delete, stale sweep, `getRow`/`listRaw`/`patchRow`.
- **`schema/`** — shared field→SQL expression + identifier validation (used by indexes and the query compiler).
- **`deploy/`** — schema diff + migration rules, partial expression indexes, sync registration.
- **`engine/`** — lease + fencing token, the fenced apply loop, replace reconciliation, `deployAndRun`, `Scheduler`. *Correctness-critical — tested alongside.*
- **`query/`** — filter DSL → parameterized SQL, multi-key sort + keyset cursor pagination.
- **`api/`** — Hono server, API-key→tenant auth, `Idempotency-Key` dedup, single-row CRUD.

## `migrations/`

- `0001_init.sql` — schema + RLS (data plane FORCEd). `0002_app_role.sql` — RLS-subject data-API role. `0003_idempotency_rls.sql`.
- Apply: `npm run migrate` (or `psql "$DATABASE_URL" -f migrations/0001_init.sql …`).

Serve the API: `npm run dev:api`. Extends `../../tsconfig.base.json`.
